// OWNER: S15 library-quickfind. Frozen export used by S11 (workspace search in chat) and
// GET /api/search. FTS5 over notes_fts (title + body), scoped to userId, snippet with « » marks
// stripped for prompts. Falls back to LIKE for 1-2 char queries (and when FTS finds nothing,
// e.g. CJK text the unicode61 tokenizer does not split).
import type { Ctx } from '../lib/http';

export interface NoteHit {
  noteId: string;
  title: string;
  folderId: string | null;
  snippet: string;
  /** Lower is better (bm25). Title hits always rank below (= better than) body-only hits. */
  rank: number;
}

export const SEARCH_MAX_QUERY = 200;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
const SNIPPET_CHARS = 140;
/** Rank offset per title tier: tier 2 = whole query in the title, 1 = every term, 0 = body only. */
const TIER_STEP = 1000;

/** Lowercase, strip diacritics, fold curly quotes. Used for title tiers and LIKE matching. */
export function foldText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase();
}

/** Search terms: runs of letters/digits. FTS syntax characters (" * ( ) : ^ - + etc.) never survive. */
export function searchTerms(q: string): string[] {
  return (foldText(q).match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 12);
}

/** An FTS5 MATCH expression: every term as a quoted prefix query, ANDed. */
export function ftsQuery(terms: string[]): string {
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

function titleTier(title: string, q: string, terms: string[]): number {
  const t = foldText(title);
  const phrase = foldText(q).trim().replace(/\s+/g, ' ');
  if (phrase && t.includes(phrase)) return 2;
  const words = t.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (terms.length > 0 && terms.every((term) => words.some((w) => w.startsWith(term)))) return 1;
  if (terms.length > 0 && terms.every((term) => t.includes(term))) return 1;
  return 0;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Plain snippet around the first occurrence of `needle` (folded match), ~SNIPPET_CHARS long. */
export function plainSnippet(body: string, needle: string): string {
  const text = collapse(body);
  if (!text) return '';
  if (!needle) return clip(text, 0);
  const lower = text.toLowerCase().indexOf(needle.toLowerCase());
  if (lower >= 0) return clip(text, Math.max(0, lower - 40));
  // Accent-insensitive fallback. foldText can change lengths (NFKD), so map folded chars back
  // to original offsets. Bounded so a huge note never makes search slow.
  const head = text.slice(0, 20_000);
  const folded: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < head.length; i++) {
    for (const ch of foldText(head[i])) {
      folded.push(ch);
      map.push(i);
    }
  }
  const at = folded.join('').indexOf(foldText(needle));
  if (at < 0) return clip(text, 0);
  return clip(text, Math.max(0, map[at] - 40));
}

function clip(text: string, start: number): string {
  let s = start;
  if (s > 0) {
    const sp = text.indexOf(' ', s);
    if (sp !== -1 && sp - s < 20) s = sp + 1;
  }
  let out = text.slice(s, s + SNIPPET_CHARS);
  if (s + SNIPPET_CHARS < text.length) {
    const sp = out.lastIndexOf(' ');
    if (sp > SNIPPET_CHARS * 0.6) out = out.slice(0, sp);
    out += '…';
  }
  return (s > 0 ? '…' : '') + out;
}

/** Strip the « » highlight marks FTS5 snippet() adds, and collapse whitespace. */
export function stripMarks(s: string): string {
  return collapse(s.replace(/[«»]/g, ''));
}

interface FtsRow { note_id: string; title: string; folder_id: string | null; body_text: string; snip: string | null; score: number }
interface LikeRow { id: string; title: string; folder_id: string | null; body_text: string; updated_at: number }

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function ftsSearch(ctx: Ctx, userId: string, q: string, terms: string[], exclude: string, limit: number): NoteHit[] {
  // bm25 weights: note_id, user_id (UNINDEXED), title ×10, body ×1. A wider candidate pool lets
  // the title tier re-rank without missing title hits that bm25 put further down.
  const rows = ctx.db.prepare(
    `SELECT f.note_id AS note_id, n.title AS title, n.folder_id AS folder_id, substr(n.body_text, 1, 600) AS body_text,
            snippet(notes_fts, 3, '«', '»', '…', 14) AS snip,
            bm25(notes_fts, 0.0, 0.0, 10.0, 1.0) AS score
       FROM notes_fts f
       JOIN notes n ON n.id = f.note_id
      WHERE notes_fts MATCH ?
        AND f.user_id = ? AND n.user_id = ? AND n.deleted_at IS NULL AND n.id <> ?
      ORDER BY score
      LIMIT ?`,
  ).all(ftsQuery(terms), userId, userId, exclude, Math.max(limit * 4, 50)) as unknown as FtsRow[];
  const seen = new Set<string>();
  const hits: NoteHit[] = [];
  for (const r of rows) {
    if (seen.has(r.note_id)) continue; // a stale duplicate FTS row must never show twice
    seen.add(r.note_id);
    const tier = titleTier(r.title, q, terms);
    let snippet = r.snip ? stripMarks(r.snip) : '';
    if (!snippet || !/[\p{L}\p{N}]/u.test(snippet)) snippet = plainSnippet(r.body_text, '');
    hits.push({ noteId: r.note_id, title: r.title, folderId: r.folder_id, snippet, rank: (2 - tier) * TIER_STEP + Number(r.score) });
  }
  return hits;
}

function likeSearch(ctx: Ctx, userId: string, q: string, terms: string[], exclude: string, limit: number): NoteHit[] {
  const needle = collapse(q);
  if (!needle) return [];
  const pat = `%${escapeLike(needle)}%`;
  // SQLite LIKE is case-insensitive for ASCII only; good enough for the short-query path.
  const rows = ctx.db.prepare(
    `SELECT id, title, folder_id, body_text, updated_at FROM notes
      WHERE user_id = ? AND deleted_at IS NULL AND id <> ?
        AND (title LIKE ? ESCAPE '\\' OR body_text LIKE ? ESCAPE '\\')
      ORDER BY (title LIKE ? ESCAPE '\\') DESC, updated_at DESC
      LIMIT ?`,
  ).all(userId, exclude, pat, pat, pat, Math.max(limit * 4, 50)) as unknown as LikeRow[];
  const fneedle = foldText(needle);
  return rows.map((r, i) => {
    const ft = foldText(r.title);
    const tier = ft.includes(fneedle) ? 2 : titleTier(r.title, q, terms);
    // Position in the updated_at order stands in for bm25 (lower = better).
    return { noteId: r.id, title: r.title, folderId: r.folder_id, snippet: plainSnippet(r.body_text, needle), rank: (2 - tier) * TIER_STEP + i / 1000 };
  });
}

/**
 * Full-text search over the user's own, non-deleted notes. Never throws on odd input:
 * FTS syntax characters are stripped, 1–2 character queries use a substring match.
 */
export function searchNotes(ctx: Ctx, userId: string, q: string, opts: { excludeNoteId?: string; limit?: number } = {}): NoteHit[] {
  const query = collapse(String(q ?? '')).slice(0, SEARCH_MAX_QUERY);
  if (!query || !userId) return [];
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? SEARCH_DEFAULT_LIMIT)), SEARCH_MAX_LIMIT);
  const exclude = opts.excludeNoteId ?? '';
  const terms = searchTerms(query);
  const letters = query.replace(/[^\p{L}\p{N}]/gu, '');

  let hits: NoteHit[] = [];
  if (letters.length > 2 && terms.length > 0) {
    try {
      hits = ftsSearch(ctx, userId, query, terms, exclude, limit);
    } catch {
      hits = []; // never surface an FTS parse error; fall through to LIKE
    }
  }
  if (hits.length === 0) hits = likeSearch(ctx, userId, query, terms, exclude, limit);
  hits.sort((a, b) => a.rank - b.rank);
  return hits.slice(0, limit);
}
