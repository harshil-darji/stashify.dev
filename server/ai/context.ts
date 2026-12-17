// OWNER: S05 ai-tasks. Frozen exports used by S11 chat.
// Long-note handling so nothing in the middle is missed (weaknesses 3 and 4).
import { MAX_NOTE_CONTEXT_CHARS } from '../../shared/ai';
import { splitSentences } from '../../shared/anchor';

export interface Chunk {
  index: number;
  /** Original text of the chunk (one or more whole blocks, <= ~1200 chars). */
  text: string;
  /** Char offset of the chunk within the note text. */
  start: number;
}

/** Marker placed where a windowed note skips text. */
export const GAP_MARKER = '[…]';

/** Size of the note head kept in front of a window. */
export const HEAD_CHARS = 2000;

interface Piece { text: string; start: number }

/** Blocks of the note text (separated by blank lines) with their offsets. */
function splitBlocks(text: string): Piece[] {
  const out: Piece[] = [];
  const re = /\n[ \t]*\n/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), start: last });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), start: last });
  return out.filter((p) => p.text.trim().length > 0);
}

/** Split one long block into pieces <= maxChars, at sentence boundaries where possible. */
function splitLongBlock(p: Piece, maxChars: number): Piece[] {
  const out: Piece[] = [];
  const sentences = splitSentences(p.text);
  let cur: Piece | null = null;
  const flush = () => { if (cur && cur.text.trim()) out.push(cur); cur = null; };
  for (const s of sentences) {
    // A sentence longer than the cap is hard-split.
    if (s.end - s.start > maxChars) {
      flush();
      for (let i = s.start; i < s.end; i += maxChars) {
        out.push({ text: p.text.slice(i, Math.min(s.end, i + maxChars)), start: p.start + i });
      }
      continue;
    }
    if (cur && s.end - (cur.start - p.start) > maxChars) flush();
    if (!cur) cur = { text: p.text.slice(s.start, s.end), start: p.start + s.start };
    else cur = { text: p.text.slice(cur.start - p.start, s.end), start: cur.start };
  }
  flush();
  return out.length ? out : [p];
}

/** Split note text (blocks joined by blank lines) into chunks of whole blocks. */
export function chunkNote(text: string, maxChars = 1200): Chunk[] {
  const max = Math.max(50, maxChars);
  const pieces: Piece[] = [];
  for (const b of splitBlocks(text)) {
    if (b.text.length > max) pieces.push(...splitLongBlock(b, max));
    else pieces.push(b);
  }
  const chunks: Chunk[] = [];
  let curStart = -1;
  let curEnd = -1;
  const flush = () => {
    if (curStart >= 0) chunks.push({ index: chunks.length, text: text.slice(curStart, curEnd), start: curStart });
    curStart = -1;
  };
  for (const p of pieces) {
    const end = p.start + p.text.length;
    if (curStart >= 0 && end - curStart > max) flush();
    if (curStart < 0) curStart = p.start;
    curEnd = end;
  }
  flush();
  return chunks;
}

// ---------- keyword ranking ----------

const STOPWORDS = new Set(
  ('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
    'me my no not of on or our she so than that the their them then there these they this to too us was we were what when ' +
    'where which who why will with would you your about after again all also am any because before being both each few ' +
    'more most other over same should some such only own just very out up down off once here while during through ' +
    'el la los las de del y en un una que es por con para se al lo le der die das und ist nicht ein eine le les des et est')
    .split(/\s+/),
);

/** Lowercased word tokens (any script), stopwords dropped, a light plural fold. */
export function tokenize(s: string): string[] {
  const words = s.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (let w of words) {
    if (STOPWORDS.has(w)) continue;
    if (w.length > 4 && w.endsWith('es') && !w.endsWith('ses')) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

/**
 * BM25-lite keyword ranking of chunks against a query (plus an optional anchor text).
 * Returns up to k chunks with a positive score, best first.
 */
export function retrieveChunks(text: string, query: string, k = 6): Chunk[] {
  const chunks = chunkNote(text);
  if (chunks.length === 0 || k <= 0) return [];
  const qTerms = [...new Set(tokenize(query))];
  if (qTerms.length === 0) return [];
  const docs = chunks.map((c) => {
    const tf = new Map<string, number>();
    const toks = tokenize(c.text);
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { c, tf, len: toks.length };
  });
  const N = docs.length;
  const avg = docs.reduce((s, d) => s + d.len, 0) / N || 1;
  const df = new Map<string, number>();
  for (const t of qTerms) df.set(t, docs.filter((d) => d.tf.has(t)).length);
  const k1 = 1.2;
  const b = 0.75;
  const scored = docs.map((d) => {
    let score = 0;
    let matched = 0;
    for (const t of qTerms) {
      const f = d.tf.get(t) ?? 0;
      if (!f) continue;
      matched++;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avg)));
    }
    // Chunks that match more distinct query terms win ties of rare single words.
    score *= 1 + matched / qTerms.length;
    return { c: d.c, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b2) => b2.score - a.score || a.c.index - b2.c.index)
    .slice(0, k)
    .map((s) => s.c);
}

// ---------- windowing ----------

/** Cut `text` to at most `max` chars, ending at a block or sentence boundary when possible. */
function headOf(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const para = slice.lastIndexOf('\n\n');
  if (para > max * 0.5) return slice.slice(0, para);
  const stop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  if (stop > max * 0.5) return slice.slice(0, stop + 1);
  return slice;
}

/** Where `focus` sits in `text` (char offset), or -1. Tries exact, then whitespace-loose, then a prefix. */
export function locateFocus(text: string, focus: string): number {
  const f = focus.trim();
  if (!f) return -1;
  let i = text.indexOf(f);
  if (i !== -1) return i;
  const words = f.split(/\s+/).filter(Boolean).slice(0, 12);
  if (words.length) {
    const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(esc.join('\\s+'));
    const m = re.exec(text);
    if (m) return m.index;
  }
  const first = f.split('\n')[0].slice(0, 80);
  if (first.length >= 12) {
    i = text.indexOf(first);
    if (i !== -1) return i;
  }
  return -1;
}

/** Expand [start,end) outwards to block boundaries without exceeding `budget` chars. */
function windowAround(text: string, start: number, end: number, budget: number): { from: number; to: number } {
  const len = Math.max(0, end - start);
  if (len >= budget) return { from: start, to: start + budget };
  const spare = budget - len;
  let from = Math.max(0, start - Math.floor(spare / 2));
  let to = Math.min(text.length, end + Math.ceil(spare / 2));
  // Give unused room on one side to the other.
  if (from === 0) to = Math.min(text.length, budget);
  if (to === text.length) from = Math.max(0, text.length - budget);
  // Snap inwards to block boundaries so the window holds whole paragraphs where possible.
  if (from > 0) {
    const nb = text.indexOf('\n\n', from);
    if (nb !== -1 && nb < start) from = nb + 2;
  }
  if (to < text.length) {
    const pb = text.lastIndexOf('\n\n', to);
    if (pb !== -1 && pb >= end) to = pb;
  }
  return { from, to };
}

/**
 * The note context for a prompt: whole note if <= MAX_NOTE_CONTEXT_CHARS, otherwise the
 * title, the first ~2k chars, and a window around `focus` (target text), with "[…]" gaps.
 * When the focus can't be located, the best-matching chunks fill the room instead.
 */
export function windowNote(text: string, focus: string, max: number = MAX_NOTE_CONTEXT_CHARS): string {
  if (text.length <= max) return text;
  const gap = `\n\n${GAP_MARKER}\n\n`;
  const head = headOf(text, Math.min(HEAD_CHARS, Math.floor(max / 4)));
  const budget = Math.max(200, max - head.length - gap.length * 2);
  const at = locateFocus(text, focus);

  if (at !== -1) {
    const focusLen = Math.min(focus.trim().length, budget);
    if (at < head.length + 200) {
      // The focus is at the top: one window from the start.
      return headOf(text, max - gap.length) + gap.trimEnd();
    }
    const { from, to } = windowAround(text, at, at + focusLen, budget);
    const start = Math.max(from, head.length);
    let out = head + (start > head.length ? gap : '') + text.slice(start, to);
    if (to < text.length) out += gap.trimEnd();
    return out;
  }

  // Focus not found: head + the most relevant chunks, in document order.
  const picked: Chunk[] = [];
  let used = 0;
  for (const c of retrieveChunks(text, focus, 40)) {
    if (c.start < head.length) continue;
    if (used + c.text.length + gap.length > budget) continue;
    picked.push(c);
    used += c.text.length + gap.length;
  }
  picked.sort((a, b) => a.start - b.start);
  let out = head;
  let prevEnd = head.length;
  for (const c of picked) {
    out += c.start > prevEnd ? gap : '\n\n';
    out += c.text;
    prevEnd = c.start + c.text.length;
  }
  if (prevEnd < text.length) out += gap.trimEnd();
  return out;
}

/**
 * Retrieved excerpts that are NOT already inside `shown` (the windowed note), best first,
 * capped at `maxChars` in total. Used for NOTE_EXCERPTS on long notes.
 */
export function extraExcerpts(text: string, query: string, shown: string, k = 4, maxChars = 4000): Chunk[] {
  if (!query.trim()) return [];
  const out: Chunk[] = [];
  let used = 0;
  for (const c of retrieveChunks(text, query, k * 3)) {
    if (shown.includes(c.text)) continue;
    if (used + c.text.length > maxChars) continue;
    out.push(c);
    used += c.text.length;
    if (out.length >= k) break;
  }
  return out;
}
