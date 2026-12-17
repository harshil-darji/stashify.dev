// OWNER: S07 anchoring-margin. Local state shared by the anchors extension (ProseMirror side)
// and the Margin (React side). noteSession.anchors / noteSession.detached remain the public
// contract; this store holds the extra detail only this slice needs.
import { createStore } from '../lib/store';
import type { MarginMode } from './layout';

export interface AnchorPosition {
  thoughtId: string;
  from: number;
  to: number;
  /** Top of the quote's first line, relative to the column (px). */
  lineTop: number;
  /** Bottom of the quote's first line, relative to the column (px). */
  lineBottom: number;
}

export interface InlineHost {
  el: HTMLElement;
  /** Threads shown under this block, in document order. */
  thoughtIds: string[];
}

export interface AnchorViewState {
  /** How threads are presented right now (decided by the Margin from placement + width). */
  mode: MarginMode;
  /** Margin-footer toggle: also anchor resolved threads. */
  showResolved: boolean;
  /** The text column; quote tops are measured relative to it. */
  column: HTMLElement | null;
  positions: Record<string, AnchorPosition>;
  /** Anchored thread ids in document order. */
  order: string[];
  /** Mobile: widget hosts placed after anchored blocks, keyed by widget key. */
  inlineHosts: Record<string, InlineHost>;
  /** Ask the Margin to move keyboard focus into this thread's card once it renders. */
  focusRequest: { id: string; n: number } | null;
}

export const anchorStore = createStore<AnchorViewState>({
  mode: 'margin',
  showResolved: false,
  column: null,
  positions: {},
  order: [],
  inlineHosts: {},
  focusRequest: null,
});

let measureFn: (() => void) | null = null;

/** The live anchors controller registers how to re-measure quote positions. Returns an unregister. */
export function registerMeasure(fn: () => void): () => void {
  measureFn = fn;
  return () => {
    if (measureFn === fn) measureFn = null;
  };
}

/** Re-measure quote tops (column resized, fonts loaded, images settled...). */
export function requestMeasure(): void {
  measureFn?.();
}

let focusCounter = 0;
export function requestCardFocus(id: string): void {
  focusCounter += 1;
  anchorStore.patch({ focusRequest: { id, n: focusCounter } });
}

export function registerInlineHost(key: string, el: HTMLElement, thoughtIds: string[]): void {
  anchorStore.set((s) => ({ ...s, inlineHosts: { ...s.inlineHosts, [key]: { el, thoughtIds } } }));
}

export function unregisterInlineHost(key: string, el: HTMLElement): void {
  const cur = anchorStore.get().inlineHosts[key];
  if (!cur || cur.el !== el) return;
  anchorStore.set((s) => {
    const next = { ...s.inlineHosts };
    delete next[key];
    return { ...s, inlineHosts: next };
  });
}
