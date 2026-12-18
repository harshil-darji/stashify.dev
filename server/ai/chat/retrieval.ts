// OWNER: S11 side-chat. What part of the note the chat model gets to see (weakness 4).
//
// Short notes go in whole (NOTE). Long notes go in as NOTE_EXCERPTS: the head of the note
// plus the chunks most relevant to this question, in note order, with "[…]" between them.
// Relevance comes from S05's retrieveChunks (keyword ranking over the question + the
// paragraph at the cursor). When the question has no words in common with the note
// ("find the error", "what's weakest here?"), keyword ranking has nothing to go on, even if
// the cursor paragraph shares words with the note, so we rank by how much checkable claim a
// chunk carries (numbers, dates, absolutes) and spread the picks over the whole note, so the
// middle is never skipped.
import { MAX_NOTE_CONTEXT_CHARS } from '../../../shared/ai';
import { chunkNote, retrieveChunks, type Chunk } from '../context';
import type { ToolResult } from '../../../shared/types';

export const EXCERPT_COUNT = 8;
export const HEAD_CHARS = 2000;
export const CHUNK_CHARS = 1200;
export const EXCERPT_GAP = '[…]';

export interface NoteContext {
  kind: 'note' | 'excerpts';
  /** The section body. */
  body: string;
  /** How many chunks (besides the head) were picked; 0 for a whole note. */
  parts: number;
  /** note_excerpts ToolResult when excerpts were used. */
  tool: ToolResult | null;
}

const STOP = new Set(
  ('a an and are as at be but by can could did do does for from had has have how i if in into is it its ' +
    'me my no not of on or our so than that the their them then there these they this to too was we were ' +
    'what when where which who why will with would you your about any some all just more most very also ' +
    'find error errors mistake mistakes wrong right check note notes part parts here please tell show ' +
    'think thing things make made want need does dont isnt whats where whole look see').split(' '),
);

export function terms(s: string): string[] {
  return (s.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1);
}

export function contentTerms(s: string): string[] {
  return terms(s).filter((t) => t.length > 2 && !STOP.has(t));
}

/** Local chunker, used only if S05's chunkNote yields nothing for a non-empty note. */
function localChunks(text: string, maxChars = CHUNK_CHARS): Chunk[] {
  const out: Chunk[] = [];
  const re = /\n\s*\n/g;
  let start = 0;
  let cur = '';
  let curStart = 0;
  const push = () => {
    if (cur.trim()) out.push({ index: out.length, text: cur, start: curStart });
    cur = '';
  };
  const blocks: { text: string; start: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    blocks.push({ text: text.slice(start, m.index), start });
    start = m.index + m[0].length;
  }
  blocks.push({ text: text.slice(start), start });
  for (const b of blocks) {
    if (cur && cur.length + 2 + b.text.length > maxChars) push();
    if (!cur) { cur = b.text; curStart = b.start; } else cur += '\n\n' + b.text;
  }
  push();
  return out;
}

function allChunks(text: string): Chunk[] {
  const c = chunkNote(text, CHUNK_CHARS);
  return c.length ? c : localChunks(text);
}

/** Keyword ranking fallback (BM25-lite), used only if retrieveChunks returns nothing. */
function localRank(chunks: Chunk[], query: string, k: number): Chunk[] {
  const q = [...new Set(contentTerms(query))];
  if (!q.length) return [];
  const docs = chunks.map((c) => terms(c.text));
  const avg = docs.reduce((a, d) => a + d.length, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const scored = chunks.map((c, i) => {
    const d = docs[i];
    let s = 0;
    for (const t of q) {
      const tf = d.filter((x) => x === t).length;
      if (!tf) continue;
      const idf = Math.log(1 + (chunks.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      s += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (d.length / (avg || 1))));
    }
    return { c, s };
  });
  return scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.c);
}

const ABSOLUTES = /\b(only|never|always|every|all|none|nobody|no one|everyone|first|last|largest|biggest|smallest|fastest|oldest|most|least|proves?|cannot|impossible|guaranteed)\b/gi;

/** How much a chunk asserts that could be checked: numbers, years, absolutes, proper names. */
export function claimScore(text: string): number {
  const words = Math.max(1, terms(text).length);
  const nums = (text.match(/\b\d[\d.,]*\b/g) ?? []).length;
  const abs = (text.match(ABSOLUTES) ?? []).length;
  const names = (text.match(/(?<![.!?]\s|^)\b[A-Z][a-z]{2,}/gm) ?? []).length;
  return (nums * 2 + abs * 2 + names) / Math.sqrt(words);
}

/** Pick k chunks for a question with no usable keywords: claim-dense, spread across the note. */
function spreadByClaims(chunks: Chunk[], k: number, exclude: Set<number>): Chunk[] {
  const pool = chunks.filter((c) => !exclude.has(c.index));
  if (pool.length <= k) return pool;
  // One pick per stratum (so beginning, middle and end are all covered), best claim score in each.
  const picks: Chunk[] = [];
  const size = pool.length / k;
  for (let s = 0; s < k; s++) {
    const slice = pool.slice(Math.floor(s * size), Math.floor((s + 1) * size));
    if (!slice.length) continue;
    picks.push(slice.reduce((best, c) => (claimScore(c.text) > claimScore(best.text) ? c : best), slice[0]));
  }
  // Then swap in globally claim-dense chunks for any weak picks.
  const ranked = [...pool].sort((a, b) => claimScore(b.text) - claimScore(a.text));
  const chosen = new Set(picks.map((c) => c.index));
  for (const strong of ranked) {
    if (chosen.has(strong.index)) continue;
    const weakest = picks.reduce((w, c) => (claimScore(c.text) < claimScore(w.text) ? c : w), picks[0]);
    if (claimScore(strong.text) <= claimScore(weakest.text) * 1.5) break;
    picks.splice(picks.indexOf(weakest), 1, strong);
    chosen.delete(weakest.index);
    chosen.add(strong.index);
  }
  return picks;
}

/**
 * Which chunks to show for a question on a long note. Always returns chunks in note order.
 * `query` is the user's message; `near` is the paragraph at the cursor.
 */
export function pickExcerpts(text: string, query: string, near: string, k = EXCERPT_COUNT): { head: string; chunks: Chunk[] } {
  const head = text.slice(0, HEAD_CHARS);
  const chunks = allChunks(text).filter((c) => c.start + c.text.length > HEAD_CHARS); // head already shown
  const q = `${query}\n${near}`.trim();
  const noteTerms = new Set(terms(text));
  // Only the question decides whether keyword ranking applies. The cursor paragraph is taken
  // from the note itself, so its words always "match" — and on a note whose paragraphs share
  // wording, ranking by them alone ignores the question and skips the middle. `near` still
  // helps rank once the question has words of its own (and goes in whole as NEAR_CURSOR).
  const hasSignal = contentTerms(query).some((t) => noteTerms.has(t));

  let picked: Chunk[] = [];
  if (hasSignal) {
    const fromS05 = retrieveChunks(text, q, k + 2).filter((c) => c.start + c.text.length > HEAD_CHARS);
    picked = (fromS05.length ? fromS05 : localRank(chunks, q, k)).slice(0, k);
  }
  if (picked.length < k) {
    // Map S05's chunks to ours by offset so we don't pick the same text twice.
    const taken = new Set<number>();
    for (const p of picked) {
      const same = chunks.find((c) => c.start <= p.start && p.start < c.start + Math.max(1, c.text.length));
      if (same) taken.add(same.index);
    }
    picked = picked.concat(spreadByClaims(chunks, k - picked.length, taken));
  }
  const seen = new Set<number>();
  const ordered = picked
    .filter((c) => (seen.has(c.start) ? false : (seen.add(c.start), true)))
    .sort((a, b) => a.start - b.start);
  return { head, chunks: ordered };
}

/** NOTE (whole) or NOTE_EXCERPTS (head + retrieved chunks) for this chat turn. */
export function noteContext(text: string, query: string, near: string, at: number, cap = MAX_NOTE_CONTEXT_CHARS): NoteContext {
  if (text.length <= cap) return { kind: 'note', body: text, parts: 0, tool: null };
  const { head, chunks } = pickExcerpts(text, query, near);
  const body = [head.trimEnd(), ...chunks.map((c) => c.text.trim())].join(`\n\n${EXCERPT_GAP}\n\n`);
  return {
    kind: 'excerpts',
    body,
    parts: chunks.length,
    tool: { tool: 'note_excerpts', input: query.slice(0, 500), output: body, at },
  };
}
