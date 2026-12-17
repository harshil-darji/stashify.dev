// OWNER: S05 ai-tasks. Validation of model output (PLAN.md §4.3) and of drawings.
// Everything a model returns is checked here before it touches the database.
import { MAX_NOTES_PER_READ, MAX_SVG_BYTES, type ModelNote, type TargetBlock } from '../../shared/ai';
import { findQuote, normalizeQuote, occurrenceAt, splitSentences } from '../../shared/anchor';
import type { ThoughtKind } from '../../shared/types';
import { tokenize } from './context';

/** Margin notes from a read are trimmed to this many characters, at a sentence boundary. */
export const MAX_READ_NOTE_CHARS = 420;
/** Thread messages (ask/answer/reply/visualize) are capped here. */
export const MAX_THREAD_TEXT_CHARS = 1600;
/** A quote that doesn't appear verbatim snaps to a target sentence with at least this token overlap. */
export const SNAP_MIN_OVERLAP = 0.6;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Trim to <= max chars, preferring the last sentence end inside the limit. */
export function trimText(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const sentences = splitSentences(t);
  let out = '';
  for (const s of sentences) {
    if (s.end > max) break;
    out = t.slice(0, s.end);
  }
  if (out.length >= Math.min(40, max / 3)) return out.trim();
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd() + '…';
}

// ---------- read output ----------

/**
 * Normalise the shapes a model may return for task=read into a flat list of raw notes.
 * Accepts the contract shape {say, notes:[…]}, a single flat note {say, quote, kind, text},
 * {note:{…}}, and an `also:[…]` array of further notes on any of these.
 * Returns null when the value isn't a read answer at all (so the caller retries).
 */
export function normalizeReadOutput(v: unknown): { say: boolean; notes: Partial<ModelNote>[] } | null {
  if (Array.isArray(v)) return { say: v.length > 0, notes: v.filter(isObj) as Partial<ModelNote>[] };
  if (!isObj(v)) return null;
  const notes: Partial<ModelNote>[] = [];
  if (Array.isArray(v.notes)) notes.push(...(v.notes.filter(isObj) as Partial<ModelNote>[]));
  if (isObj(v.note)) notes.push(v.note as Partial<ModelNote>);
  if (typeof v.quote === 'string' && typeof v.text === 'string') notes.push({ quote: v.quote, kind: v.kind as ModelNote['kind'], text: v.text });
  if (Array.isArray(v.also)) notes.push(...(v.also.filter(isObj) as Partial<ModelNote>[]));
  const hasSay = typeof v.say === 'boolean';
  if (!hasSay && notes.length === 0 && !('notes' in v)) return null;
  const say = (hasSay ? (v.say as boolean) : true) && notes.length > 0;
  return { say, notes: say ? notes : [] };
}

export interface QuoteHit {
  /** The quote as it appears in the target (original characters). */
  quote: string;
  blockId: string;
  /** Index into the targets array. */
  targetIndex: number;
  /** Occurrence of the quote in the (joined) block text. */
  occurrence: number;
  snapped: boolean;
}

/** Strip wrapping quote marks and trailing ellipses a model sometimes adds to a quote. */
function repairQuote(q: string): string[] {
  const out: string[] = [];
  let s = q.trim();
  const push = (x: string) => { const t = x.trim(); if (t && !out.includes(t)) out.push(t); };
  push(s);
  s = s.replace(/^["'“”‘’«»„]+|["'“”‘’«»„]+$/g, '');
  push(s);
  s = s.replace(/(?:\.\.\.|…)+$/u, '').replace(/^(?:\.\.\.|…)+/u, '');
  push(s);
  // A quote may name the block it came from.
  push(s.replace(/^\[block [^\]]+\]\s*/, ''));
  return out;
}

function sentencesOf(targets: TargetBlock[]): { text: string; targetIndex: number; start: number }[] {
  const out: { text: string; targetIndex: number; start: number }[] = [];
  targets.forEach((t, i) => { for (const s of splitSentences(t.text)) out.push({ text: s.text, targetIndex: i, start: s.start }); });
  return out;
}

/** The full text of a block, joining every target piece that shares its blockId. */
function blockTextFor(targets: TargetBlock[], blockId: string): { text: string; offsetOf: (i: number) => number } {
  let text = '';
  const offsets = new Map<number, number>();
  targets.forEach((t, i) => {
    if (t.blockId !== blockId) return;
    if (text) text += ' ';
    offsets.set(i, text.length);
    text += t.text;
  });
  return { text, offsetOf: (i) => offsets.get(i) ?? 0 };
}

/**
 * Locate a model's quote in the targets: verbatim (whitespace- and quote-mark-normalised),
 * after light repair, or snapped to the target sentence with the highest token overlap
 * (>= SNAP_MIN_OVERLAP). Returns null when it can't be tied to the target.
 */
export function locateQuote(targets: TargetBlock[], rawQuote: string): QuoteHit | null {
  const texts = targets.map((t) => t.text);
  for (const q of repairQuote(rawQuote)) {
    const m = findQuote(texts, q);
    if (!m) continue;
    const t = targets[m.blockIndex];
    const exact = t.text.slice(m.start, m.end);
    const block = blockTextFor(targets, t.blockId);
    return {
      quote: exact,
      blockId: t.blockId,
      targetIndex: m.blockIndex,
      occurrence: occurrenceAt(block.text, exact, block.offsetOf(m.blockIndex) + m.start),
      snapped: false,
    };
  }
  // Snap to the closest sentence by token overlap.
  const qTok = tokenize(rawQuote);
  if (qTok.length < 3) return null;
  const qSet = new Set(qTok);
  let best: { s: ReturnType<typeof sentencesOf>[number]; score: number; dice: number } | null = null;
  for (const s of sentencesOf(targets)) {
    const sSet = new Set(tokenize(s.text));
    if (sSet.size === 0) continue;
    let inter = 0;
    for (const w of qSet) if (sSet.has(w)) inter++;
    const score = inter / qSet.size;
    const dice = (2 * inter) / (qSet.size + sSet.size);
    if (!best || score > best.score || (score === best.score && dice > best.dice)) best = { s, score, dice };
  }
  if (!best || best.score < SNAP_MIN_OVERLAP || best.dice < 0.3) return null;
  const t = targets[best.s.targetIndex];
  const block = blockTextFor(targets, t.blockId);
  return {
    quote: best.s.text,
    blockId: t.blockId,
    targetIndex: best.s.targetIndex,
    occurrence: occurrenceAt(block.text, best.s.text, block.offsetOf(best.s.targetIndex) + best.s.start),
    snapped: true,
  };
}

export interface ValidNote {
  quote: string;
  blockId: string;
  occurrence: number;
  kind: Extract<ThoughtKind, 'question' | 'remark'>;
  text: string;
}

export interface ReadValidation {
  notes: ValidNote[];
  dropped: number;
}

/**
 * §4.3 steps 2–4: every quote must be in a TARGET block (or snap to one), no repeats of
 * existing threads or of each other, text trimmed, kind defaulted, at most `max` notes.
 */
export function validateReadNotes(
  raw: Partial<ModelNote>[],
  targets: TargetBlock[],
  existingQuotes: string[],
  max = MAX_NOTES_PER_READ,
): ReadValidation {
  const seen = new Set(existingQuotes.map(normalizeQuote).filter(Boolean));
  const notes: ValidNote[] = [];
  let dropped = 0;
  for (const n of raw) {
    const text = trimText(str(n.text), MAX_READ_NOTE_CHARS);
    const rawQuote = str(n.quote);
    if (!text || !rawQuote.trim()) { dropped++; continue; }
    const hit = locateQuote(targets, rawQuote);
    if (!hit) { dropped++; continue; }
    const key = normalizeQuote(hit.quote);
    if (seen.has(key)) { dropped++; continue; }
    if (notes.length >= max) { dropped++; continue; }
    seen.add(key);
    notes.push({
      quote: hit.quote,
      blockId: hit.blockId,
      occurrence: hit.occurrence,
      kind: n.kind === 'remark' ? 'remark' : 'question',
      text,
    });
  }
  return { notes, dropped };
}

// ---------- thread outputs ----------

export interface ThreadOut { text: string; kind?: ThoughtKind; draw: boolean; drawBrief: string | null }

const KINDS: ThoughtKind[] = ['question', 'remark', 'answer', 'sketch'];

/** ask | answer | visualize. Null when the model gave no usable text (caller retries). */
export function normalizeThreadOutput(v: unknown): ThreadOut | null {
  if (!isObj(v)) return null;
  const text = trimText(str(v.text) || str(v.reply) || str(v.message), MAX_THREAD_TEXT_CHARS);
  if (!text) return null;
  const kind = KINDS.includes(v.kind as ThoughtKind) ? (v.kind as ThoughtKind) : undefined;
  const brief = str(v.drawBrief).trim();
  return { text, kind, draw: v.draw === true, drawBrief: brief ? brief.slice(0, 600) : null };
}

export interface ReplyOut { text: string; resolved: boolean; draw: boolean; redraw: boolean; drawBrief: string | null }

/** reply. Null when the model gave no usable text. */
export function normalizeReplyOutput(v: unknown): ReplyOut | null {
  if (!isObj(v)) return null;
  const text = trimText(str(v.text) || str(v.reply) || str(v.message), MAX_THREAD_TEXT_CHARS);
  if (!text) return null;
  const brief = str(v.drawBrief).trim();
  return {
    text,
    resolved: v.resolved === true,
    draw: v.draw === true,
    redraw: v.redraw === true,
    drawBrief: brief ? brief.slice(0, 600) : null,
  };
}

// ---------- drawings ----------

/**
 * Pull one <svg> element out of the model's answer and defang it. Regex only: this is
 * defence in depth; the browser sanitises for real (S13 sanitizeSvg). Null when unusable.
 */
export function cleanSvg(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const open = raw.search(/<svg[\s>]/i);
  const close = raw.toLowerCase().lastIndexOf('</svg>');
  if (open === -1 || close === -1 || close < open) return null;
  let svg = raw.slice(open, close + 6);
  // Exactly one svg element (no nested or concatenated ones).
  if ((svg.match(/<svg[\s>]/gi) ?? []).length !== 1) return null;
  svg = svg
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script[^>]*\/?>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/<foreignObject[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href\s*=\s*["']?)\s*javascript:[^"'\s>]*/gi, '$1#');
  if (Buffer.byteLength(svg, 'utf8') > MAX_SVG_BYTES) return null;
  return svg;
}

export interface DrawOut { caption: string; svg: string }

export function normalizeDrawOutput(v: unknown): DrawOut | null {
  if (!isObj(v)) return null;
  const svg = cleanSvg(v.svg);
  if (!svg) return null;
  return { caption: trimText(str(v.caption) || 'A sketch', 200), svg };
}
