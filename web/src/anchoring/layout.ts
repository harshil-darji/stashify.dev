// OWNER: S07 anchoring-margin. Pure layout helpers (no DOM): card stacking, side assignment for
// two margins, which presentation the margin uses at a given width, and the hand-drawn
// connector path. Everything here is deterministic so the margin never jitters between frames.
import type { Placement } from '../../../shared/types';

export interface LayoutItem { id: string; top: number; height: number }

function byTopThenId(a: LayoutItem, b: LayoutItem): number {
  return a.top - b.top || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function safeHeight(h: number): number {
  return Number.isFinite(h) && h > 0 ? h : 0;
}

/**
 * Return non-overlapping tops for cards that want to sit at `top`.
 *  - The active card keeps its desired top; cards after it are pushed down, cards before it up.
 *  - With no active card, cards are pushed down in reading order.
 *  - Nothing goes above `minTop`; if pushing up would, the stack is pushed back down (and only
 *    then may the active card move, because no overlap beats pinning).
 * Ties are broken by id, so equal input always gives equal output.
 */
export function layoutCards(
  items: LayoutItem[],
  activeId: string | null,
  gap = 12,
  minTop = Number.NEGATIVE_INFINITY,
): Record<string, number> {
  const sorted = [...items].sort(byTopThenId);
  const n = sorted.length;
  const tops: number[] = new Array(n);
  const h = (i: number) => safeHeight(sorted[i].height);
  const ai = activeId ? sorted.findIndex((it) => it.id === activeId) : -1;

  const downFrom = (start: number) => {
    for (let i = start; i < n; i++) {
      const floor = i === 0 ? minTop : tops[i - 1] + h(i - 1) + gap;
      tops[i] = Math.max(tops[i] ?? sorted[i].top, floor);
    }
  };

  if (ai === -1) {
    for (let i = 0; i < n; i++) tops[i] = sorted[i].top;
    downFrom(0);
  } else {
    tops[ai] = Math.max(sorted[ai].top, minTop);
    for (let i = ai + 1; i < n; i++) tops[i] = Math.max(sorted[i].top, tops[i - 1] + h(i - 1) + gap);
    for (let i = ai - 1; i >= 0; i--) tops[i] = Math.min(sorted[i].top, tops[i + 1] - gap - h(i));
    if (n > 0 && tops[0] < minTop) downFrom(0);
  }

  const out: Record<string, number> = {};
  sorted.forEach((it, i) => { out[it.id] = tops[i]; });
  return out;
}

export type Side = 'left' | 'right';

/**
 * Two-margin placement: walk the cards in reading order and put each on the left if it fits
 * there at its desired top (below the previous left card plus the gap), otherwise on the right.
 */
export function assignSides(items: LayoutItem[], gap = 12): Record<string, Side> {
  const out: Record<string, Side> = {};
  let leftBottom = Number.NEGATIVE_INFINITY;
  for (const it of [...items].sort(byTopThenId)) {
    if (it.top >= leftBottom + gap) {
      out[it.id] = 'left';
      leftBottom = it.top + safeHeight(it.height);
    } else {
      out[it.id] = 'right';
    }
  }
  return out;
}

// ---------- presentation by width ----------

/** Below this viewport width cards go inline under their paragraph. */
export const INLINE_BELOW = 900;
/** From this viewport width, placement 'both' may use the left margin too. */
export const BOTH_FROM = 1200;
/** Space between the text column and a card (the connector lives here). */
export const MARGIN_GUTTER = 40; // matches the --margin-gap token
/** Breathing room between a card and the window edge. */
export const EDGE_PAD = 16;
export const MIN_CARD_WIDTH = 200;
export const MAX_CARD_WIDTH = 264;

export type MarginMode = 'margin' | 'inline' | 'marks';

export interface MarginSpace {
  /** Viewport width (px). */
  viewport: number;
  /** Free space left of the column (px). */
  left: number;
  /** Free space right of the column (px). */
  right: number;
}

export interface ResolvedMode {
  mode: MarginMode;
  /** Only meaningful in 'margin' mode. */
  sides: 'both' | 'right';
  /** Card widths for each margin (px); 0 when that margin is unused. */
  rightWidth: number;
  leftWidth: number;
}

function cardWidthFor(space: number, maxCard: number): number {
  return Math.min(Math.max(MIN_CARD_WIDTH, maxCard), Math.floor(space - MARGIN_GUTTER - EDGE_PAD));
}

/**
 * Decide how threads are shown. 'marks' wins at every width (a mark opens a popover card).
 * Otherwise the margin is used when the viewport is wide enough AND there is real room beside
 * the column; when there isn't, cards go inline so nothing is ever clipped. `maxCard` is the
 * card width the person dragged the margin to (cards never grow past the room there is).
 */
export function resolveMode(placement: Placement, space: MarginSpace, maxCard = MAX_CARD_WIDTH): ResolvedMode {
  if (placement === 'marks') return { mode: 'marks', sides: 'right', rightWidth: 0, leftWidth: 0 };
  const rightWidth = cardWidthFor(space.right, maxCard);
  if (space.viewport < INLINE_BELOW || rightWidth < MIN_CARD_WIDTH) {
    return { mode: 'inline', sides: 'right', rightWidth: 0, leftWidth: 0 };
  }
  const leftWidth = cardWidthFor(space.left, maxCard);
  if (placement === 'both' && space.viewport >= BOTH_FROM && leftWidth >= MIN_CARD_WIDTH) {
    return { mode: 'margin', sides: 'both', rightWidth, leftWidth };
  }
  return { mode: 'margin', sides: 'right', rightWidth, leftWidth: 0 };
}

// ---------- hand-drawn connector ----------

/** FNV-1a 32-bit hash: stable seed from a thread id. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export interface ConnectorPaths {
  /** The main stroke. */
  main: string;
  /** A second, fainter pass slightly off the first: reads as a pen line, not a vector line. */
  echo: string;
}

/**
 * A pen-like cubic from (x1,y1) (the column edge, at the quote's line) to (x2,y2) (the card).
 * The wobble comes from the thread id, so a card's connector looks the same every time.
 */
export function connectorPath(x1: number, y1: number, x2: number, y2: number, id: string): ConnectorPaths {
  const rnd = seededRandom(hashSeed(id));
  const j = (amp: number) => (rnd() * 2 - 1) * amp;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const bow = Math.min(6, 1.5 + Math.abs(dy) * 0.04); // a longer drop bows a little more
  const sx = x1 + j(0.8);
  const sy = y1 + j(0.8);
  const c1x = x1 + dx * (0.38 + j(0.08));
  const c1y = y1 + dy * (0.05 + Math.abs(j(0.08))) + j(bow);
  const c2x = x1 + dx * (0.62 + j(0.08));
  const c2y = y2 - dy * (0.05 + Math.abs(j(0.08))) + j(bow);
  const ex = x2 + j(0.6);
  const ey = y2 + j(0.6);
  const main = `M${r1(sx)} ${r1(sy)} C${r1(c1x)} ${r1(c1y)} ${r1(c2x)} ${r1(c2y)} ${r1(ex)} ${r1(ey)}`;
  const o = 0.7 + rnd() * 0.5;
  const echo = `M${r1(sx + 1.2)} ${r1(sy + o)} C${r1(c1x + j(1))} ${r1(c1y + o + j(1))} ${r1(c2x + j(1))} ${r1(c2y + o + j(1))} ${r1(ex - 1.5)} ${r1(ey + o * 0.6)}`;
  return { main, echo };
}
