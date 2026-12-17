// OWNER: S08 readalong-client. Pure helpers for the read-along loop: block hashing, word counts and
// chunking changed blocks into read requests that respect the server's target limits.
import { MAX_TARGET_BLOCKS, MAX_TARGET_CHARS, type TargetBlock } from '../../../shared/ai';
import { normalizeQuote, splitSentences } from '../../../shared/anchor';

/** FNV-1a over the whitespace-normalised text: a trailing space doesn't count as a change. */
export function hashText(text: string): string {
  const s = normalizeQuote(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ':' + s.length.toString(36);
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

/** Words in a block. CJK text has no spaces, so two CJK characters count as a word. */
export function wordCount(text: string): number {
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const cjk = (text.match(CJK_RE) ?? []).length;
  return Math.max(words, Math.floor(cjk / 2));
}

/** Minimum words before a block is worth reading. */
export const MIN_READ_WORDS = 4;

/**
 * Split a block longer than `max` chars into pieces at sentence boundaries. Every piece is an exact
 * substring of `text` (so quotes taken from it are found in the block) and at most `max` chars.
 * A single sentence longer than `max` is cut at the last space before the limit.
 */
export function splitLongBlock(text: string, max = MAX_TARGET_CHARS): string[] {
  if (text.length <= max) return text.trim() ? [text] : [];
  const out: string[] = [];
  const pushHard = (start: number, end: number) => {
    let s = start;
    while (s < end) {
      while (s < end && /\s/.test(text[s])) s++;
      if (s >= end) break;
      let e = Math.min(end, s + max);
      if (e < end) {
        const cut = text.lastIndexOf(' ', e);
        if (cut > s + max / 2) e = cut;
      }
      const piece = text.slice(s, e).trimEnd();
      if (piece) out.push(piece);
      s = e;
    }
  };
  let pieceStart = -1;
  let pieceEnd = -1;
  for (const s of splitSentences(text)) {
    if (s.end - s.start > max) {
      if (pieceStart !== -1) out.push(text.slice(pieceStart, pieceEnd));
      pieceStart = -1;
      pushHard(s.start, s.end);
      continue;
    }
    if (pieceStart === -1) {
      pieceStart = s.start;
      pieceEnd = s.end;
    } else if (s.end - pieceStart <= max) {
      pieceEnd = s.end;
    } else {
      out.push(text.slice(pieceStart, pieceEnd));
      pieceStart = s.start;
      pieceEnd = s.end;
    }
  }
  if (pieceStart !== -1) out.push(text.slice(pieceStart, pieceEnd));
  return out.filter((p) => p.trim());
}

export interface BatchLimits {
  maxBlocks: number;
  maxChars: number;
}

/**
 * Group candidate blocks (already in document order) into read batches: each batch has at most
 * `maxBlocks` targets and at most `maxChars` characters in total. Long blocks become several targets
 * with the same blockId. Nothing is dropped: every character of every candidate's sentences lands
 * in exactly one batch, in order.
 */
export function buildBatches(
  candidates: TargetBlock[],
  limits: BatchLimits = { maxBlocks: MAX_TARGET_BLOCKS, maxChars: MAX_TARGET_CHARS },
): TargetBlock[][] {
  const targets: TargetBlock[] = [];
  for (const c of candidates) {
    for (const piece of splitLongBlock(c.text, limits.maxChars)) targets.push({ blockId: c.blockId, text: piece });
  }
  const batches: TargetBlock[][] = [];
  let cur: TargetBlock[] = [];
  let chars = 0;
  for (const t of targets) {
    if (cur.length && (cur.length >= limits.maxBlocks || chars + t.text.length > limits.maxChars)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(t);
    chars += t.text.length;
  }
  if (cur.length) batches.push(cur);
  return batches;
}
