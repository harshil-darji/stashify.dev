// OWNER: S07 anchoring-margin (planner wrote the reference implementation; S07 owns
// tests/shared/anchor.test.ts and may improve internals, but export signatures are frozen
// because S05 (server validation) and S08 (read-along) import them).
//
// Quote anchoring. A thread is tied to a quoted piece of text, not to offsets.
// Matching is whitespace-normalised (runs of whitespace = one space, NBSP = space,
// curly quotes/apostrophes = straight, NFC). A thread whose quote is no longer found
// anywhere in the note leaves the margin (it is "detached", not deleted).

export interface NormalizedText {
  /** Normalised string. */
  text: string;
  /** map[i] = index in the original string of normalised char i. map has length text.length + 1. */
  map: number[];
}

const QUOTE_FOLD: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201B': "'",
  '\u201C': '"', '\u201D': '"', '\u201E': '"', '\u201F': '"',
  '\u2032': "'", '\u2033': '"', '\u00A0': ' ', '\u2009': ' ', '\u202F': ' ',
  '\u2013': '-', '\u2014': '-',
};

/** Normalise for matching, keeping a map back to original offsets. */
export function normalizeWithMap(input: string): NormalizedText {
  const src = input.normalize('NFC');
  // NFC can change length; when it does we fall back to mapping on the NFC string,
  // which is what ProseMirror text holds in practice (browsers emit NFC).
  let text = '';
  const map: number[] = [];
  let pendingSpace = false;
  let spaceAt = 0;
  for (let i = 0; i < src.length; i++) {
    let ch = src[i];
    ch = QUOTE_FOLD[ch] ?? ch;
    if (/\s/.test(ch)) {
      if (!pendingSpace) { pendingSpace = true; spaceAt = i; }
      continue;
    }
    if (pendingSpace) {
      if (text.length > 0) { text += ' '; map.push(spaceAt); }
      pendingSpace = false;
    }
    text += ch;
    map.push(i);
  }
  map.push(src.length);
  return { text, map };
}

export function normalizeQuote(s: string): string {
  return normalizeWithMap(s).text;
}

export interface QuoteMatch {
  blockIndex: number;
  /** Offsets into the ORIGINAL block text. */
  start: number;
  end: number;
  occurrence: number;
}

function allIndexes(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let i = hay.indexOf(needle);
  while (i !== -1) { out.push(i); i = hay.indexOf(needle, i + 1); }
  return out;
}

/**
 * Find `quote` in `blocks` (plain text per top-level block, in document order).
 * Search order: the hinted block (by index) first, using `occurrence`; then every
 * block by distance from the hint. Returns null if the quote is gone.
 */
export function findQuote(
  blocks: string[],
  quote: string,
  hint?: { blockIndex?: number; occurrence?: number },
): QuoteMatch | null {
  return findQuoteIn(blocks.map((b) => normalizeWithMap(b)), quote, hint);
}

/**
 * Same as `findQuote`, over blocks that are already normalised (callers that anchor many
 * quotes per pass normalise each block once). Ambiguity is resolved in this order:
 *  1. the hinted block, at the stored occurrence (or the nearest one that still exists);
 *  2. the other blocks, nearest to the hint first (ties: the earlier block), first occurrence.
 * Without a hint, the first occurrence in document order wins.
 */
export function findQuoteIn(
  blocks: readonly NormalizedText[],
  quote: string,
  hint?: { blockIndex?: number; occurrence?: number },
): QuoteMatch | null {
  const q = normalizeQuote(quote);
  if (!q) return null;
  const n = blocks.length;
  const h = hint?.blockIndex;
  const hinted = h !== undefined && Number.isInteger(h) && h >= 0 && h < n ? h : undefined;
  const visit = (bi: number): QuoteMatch | null => {
    const nb = blocks[bi];
    if (nb.text.length < q.length) return null;
    const hits = allIndexes(nb.text, q);
    if (hits.length === 0) return null;
    const wanted = bi === hinted ? Math.max(0, Math.floor(hint?.occurrence ?? 0)) : 0;
    const want = Math.min(wanted, hits.length - 1);
    const at = hits[want];
    return { blockIndex: bi, start: nb.map[at], end: nb.map[at + q.length - 1] + 1, occurrence: want };
  };
  if (hinted === undefined) {
    for (let bi = 0; bi < n; bi++) {
      const m = visit(bi);
      if (m) return m;
    }
    return null;
  }
  // Walk outwards from the hint: h, h-1, h+1, h-2, h+2, ... (earlier block first on ties).
  for (let d = 0; d < n; d++) {
    const before = hinted - d;
    const after = hinted + d;
    if (before < 0 && after >= n) break;
    if (before >= 0) {
      const m = visit(before);
      if (m) return m;
    }
    if (d > 0 && after < n) {
      const m = visit(after);
      if (m) return m;
    }
  }
  return null;
}

/** Occurrence index of `quote` at original offset `start` inside `blockText`. */
export function occurrenceAt(blockText: string, quote: string, start: number): number {
  const n = normalizeWithMap(blockText);
  const q = normalizeQuote(quote);
  const hits = allIndexes(n.text, q);
  let best = 0;
  hits.forEach((h, i) => { if (n.map[h] <= start) best = i; });
  return best;
}

export interface Sentence {
  text: string;
  start: number;
  end: number;
}

/**
 * Split block text into sentences (original offsets). Handles ., !, ?, …, CJK 。！？,
 * closing quotes/brackets after the terminator, and common abbreviations (e.g., i.e., Dr., vs.).
 */
export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  const abbrev = /\b(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|Prof|St|No|Fig|cf|approx)\.$/i;
  let start = 0;
  const push = (end: number) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const t = raw.trim();
    if (t) out.push({ text: t, start: start + lead, end: start + lead + t.length });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') { push(i + 1); continue; }
    if ('.!?…。！？'.includes(ch)) {
      let j = i + 1;
      while (j < text.length && '.!?…"\'”’)]'.includes(text[j])) j++;
      if (ch === '.' && abbrev.test(text.slice(start, i + 1))) continue;
      if (ch === '.' && /\d/.test(text[i - 1] ?? '') && /\d/.test(text[j] ?? '')) continue; // 3.14
      if (j >= text.length || /\s/.test(text[j]) || '。！？'.includes(ch)) { push(j); i = j - 1; }
    }
  }
  push(text.length);
  return out;
}

/** The sentence containing original offset `pos`, or null. */
export function sentenceAt(text: string, pos: number): Sentence | null {
  return splitSentences(text).find((s) => pos >= s.start && pos <= s.end) ?? null;
}
