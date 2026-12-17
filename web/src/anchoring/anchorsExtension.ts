// OWNER: S07 anchoring-margin. ProseMirror plugin that decorates every anchored quote with a
// dotted underline (class "anchor"), the active one with a wash ("anchor is-active"), and
// recomputes noteSession.anchors/detached after each doc change (rAF-throttled).
//
// Flow: a doc change only maps the existing decorations (cheap, keeps them glued to the text);
// one animation frame later the controller re-anchors every visible thread from its quote,
// dispatches the new decorations as a meta-only transaction, then measures where each quote
// sits relative to the column and publishes it for the Margin.
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { DecorationSet, type EditorView } from '@tiptap/pm/view';
import { noteSession, setActiveThought, type AnchorRect } from '../state/noteSession';
import type { Thought } from '../../../shared/types';
import {
  anchorStore,
  registerInlineHost,
  registerMeasure,
  requestCardFocus,
  unregisterInlineHost,
  type AnchorPosition,
} from './anchorStore';
import { buildDecorations, computeAnchors, type AnchorRange } from './compute';
import './anchors.css';

export interface AnchorsPluginState {
  deco: DecorationSet;
  ranges: AnchorRange[];
  detached: string[];
}

export const anchorsKey = new PluginKey<AnchorsPluginState>('anchors');

const controllers = new WeakMap<EditorView, AnchorsController>();
let live = 0;

const raf: (cb: () => void) => number =
  typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16) as unknown as number;
const caf: (h: number) => void =
  typeof cancelAnimationFrame === 'function' ? (h) => cancelAnimationFrame(h) : (h) => clearTimeout(h);

function sameRects(a: Record<string, AnchorRect>, b: Record<string, AnchorRect>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = a[k];
    const y = b[k];
    if (!y || x.from !== y.from || x.to !== y.to || x.top !== y.top || x.side !== y.side) return false;
  }
  return true;
}

function samePositions(a: Record<string, AnchorPosition>, b: Record<string, AnchorPosition>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = a[k];
    const y = b[k];
    if (!y || x.from !== y.from || x.to !== y.to || x.lineTop !== y.lineTop || x.lineBottom !== y.lineBottom) return false;
  }
  return true;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

class AnchorsController {
  private frame = 0;
  private destroyed = false;
  private lastSig = '';
  private lastDoc: EditorState['doc'] | null = null;
  private lastThoughts: Thought[] | null = null;
  private lastActive: string | null = null;
  private unsubs: (() => void)[] = [];

  constructor(private view: EditorView) {
    controllers.set(view, this);
    const ns = noteSession.get();
    this.lastThoughts = ns.thoughts;
    this.lastActive = ns.activeThoughtId;
    this.unsubs.push(
      noteSession.subscribe(() => {
        const s = noteSession.get();
        if (s.thoughts !== this.lastThoughts || s.activeThoughtId !== this.lastActive) {
          this.lastThoughts = s.thoughts;
          this.lastActive = s.activeThoughtId;
          this.schedule();
        }
      }),
    );
    let prev = anchorStore.get();
    this.unsubs.push(
      anchorStore.subscribe(() => {
        const s = anchorStore.get();
        if (s.mode !== prev.mode || s.showResolved !== prev.showResolved) this.schedule();
        else if (s.column !== prev.column) this.measure();
        prev = s;
      }),
    );
    this.unsubs.push(registerMeasure(() => this.measure()));
    live += 1;
    this.schedule();
  }

  update(view: EditorView, prevState: EditorState): void {
    this.view = view;
    if (view.state.doc !== prevState.doc) this.schedule();
  }

  schedule(): void {
    if (this.frame || this.destroyed) return;
    this.frame = raf(() => {
      this.frame = 0;
      this.run();
    });
  }

  /** Re-anchor now (tests and the rAF callback). */
  run(): void {
    if (this.destroyed) return;
    const view = this.view;
    if (view.composing) {
      // Never redraw decorations under an IME composition; try again once it settles.
      setTimeout(() => this.schedule(), 60);
      return;
    }
    const { thoughts, activeThoughtId } = noteSession.get();
    const { mode, showResolved } = anchorStore.get();
    const doc = view.state.doc;
    const pass = computeAnchors(doc, thoughts, { showResolved });
    const sig = JSON.stringify([pass.ranges.map((r) => [r.thoughtId, r.from, r.to]), activeThoughtId, mode]);
    if (sig !== this.lastSig || doc !== this.lastDoc) {
      this.lastSig = sig;
      this.lastDoc = doc;
      const deco = buildDecorations(doc, pass.ranges, {
        activeId: activeThoughtId,
        mode,
        onMark: (id) => {
          const cur = noteSession.get().activeThoughtId;
          setActiveThought(cur === id ? null : id);
          if (cur !== id) requestCardFocus(id);
        },
        onHost: registerInlineHost,
        onHostGone: unregisterInlineHost,
      });
      const next: AnchorsPluginState = { deco, ranges: pass.ranges, detached: pass.detached };
      view.dispatch(view.state.tr.setMeta(anchorsKey, next).setMeta('addToHistory', false));
    }
    this.measure();
  }

  /** Measure quote lines relative to the column and publish them. */
  measure(): void {
    if (this.destroyed) return;
    const view = this.view;
    const st = anchorsKey.getState(view.state);
    if (!st) return;
    const column = anchorStore.get().column ?? (view.dom as HTMLElement);
    let colTop = 0;
    try {
      colTop = column.getBoundingClientRect().top;
    } catch {
      colTop = 0;
    }
    const prevAnchors = noteSession.get().anchors;
    const anchors: Record<string, AnchorRect> = {};
    const positions: Record<string, AnchorPosition> = {};
    for (const r of st.ranges) {
      let lineTop = 0;
      let lineBottom = 0;
      try {
        const c = view.coordsAtPos(Math.min(r.from + 1, r.to), -1);
        lineTop = Math.round(c.top - colTop);
        lineBottom = Math.round(c.bottom - colTop);
      } catch {
        // No layout (jsdom, hidden editor): keep zeros; the margin still lists the card.
      }
      if (anchors[r.thoughtId]) continue; // duplicate thread ids are ignored
      anchors[r.thoughtId] = {
        thoughtId: r.thoughtId,
        from: r.from,
        to: r.to,
        top: lineTop,
        side: prevAnchors[r.thoughtId]?.side ?? 'right',
      };
      positions[r.thoughtId] = { thoughtId: r.thoughtId, from: r.from, to: r.to, lineTop, lineBottom };
    }
    const ns = noteSession.get();
    if (!sameRects(ns.anchors, anchors) || !sameList(ns.detached, st.detached)) {
      noteSession.patch({ anchors, detached: st.detached });
    }
    const as = anchorStore.get();
    const order = st.ranges.map((r) => r.thoughtId);
    if (!samePositions(as.positions, positions) || !sameList(as.order, order)) {
      anchorStore.patch({ positions, order });
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.frame) caf(this.frame);
    this.frame = 0;
    this.unsubs.forEach((u) => u());
    controllers.delete(this.view);
    live -= 1;
    if (live === 0) anchorStore.patch({ positions: {}, order: [], inlineHosts: {} });
  }
}

/** Run the anchoring pass synchronously (tests; also handy after programmatic bulk edits). */
export function flushAnchors(editor: Editor): void {
  controllers.get(editor.view)?.run();
}

function anchorIdAt(view: EditorView, target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest('.anchor[data-thought-id]');
  if (!el || !view.dom.contains(el)) return null;
  return el.getAttribute('data-thought-id');
}

/** Move to the next/previous anchored thread from the caret (or the active one) and focus its card. */
export function stepThread(editor: Editor, dir: 1 | -1): boolean {
  const st = anchorsKey.getState(editor.state);
  if (!st || st.ranges.length === 0) return false;
  const active = noteSession.get().activeThoughtId;
  const cur = st.ranges.find((r) => r.thoughtId === active);
  const here = cur ? cur.from : editor.state.selection.from;
  let pick: AnchorRange | undefined;
  if (dir === 1) {
    pick = st.ranges.find((r) => (cur ? r.from > here || (r.from === here && r.thoughtId > cur.thoughtId) : r.to >= here));
  } else {
    for (const r of st.ranges) {
      if (cur ? r.from < here || (r.from === here && r.thoughtId < cur.thoughtId) : r.from < here) pick = r;
    }
  }
  if (!pick) return false;
  setActiveThought(pick.thoughtId);
  requestCardFocus(pick.thoughtId);
  return true;
}

export function anchorsExtension() {
  return Extension.create({
    name: 'anchors',
    addKeyboardShortcuts() {
      return {
        'Mod-Alt-ArrowDown': () => stepThread(this.editor, 1),
        'Mod-Alt-ArrowUp': () => stepThread(this.editor, -1),
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin<AnchorsPluginState>({
          key: anchorsKey,
          state: {
            init: () => ({ deco: DecorationSet.empty, ranges: [], detached: [] }),
            apply(tr, prev) {
              const meta = tr.getMeta(anchorsKey) as AnchorsPluginState | undefined;
              if (meta) return meta;
              if (!tr.docChanged) return prev;
              // Keep the marks glued to the text until the next pass re-anchors from the quotes.
              return {
                deco: prev.deco.map(tr.mapping, tr.doc),
                ranges: prev.ranges
                  .map((r) => ({
                    ...r,
                    from: tr.mapping.map(r.from, 1),
                    to: tr.mapping.map(r.to, -1),
                    blockPos: tr.mapping.map(r.blockPos, 1),
                    blockEnd: tr.mapping.map(r.blockEnd, -1),
                  }))
                  .filter((r) => r.to > r.from),
                detached: prev.detached,
              };
            },
          },
          props: {
            decorations(state) {
              return anchorsKey.getState(state)?.deco ?? DecorationSet.empty;
            },
            handleClick(view, _pos, event) {
              const id = anchorIdAt(view, event.target);
              const active = noteSession.get().activeThoughtId;
              if (id) {
                if (id !== active) setActiveThought(id);
              } else if (active && anchorStore.get().mode !== 'inline') {
                // Clicking elsewhere in the text lets the active note settle back.
                setActiveThought(null);
              }
              return false; // never swallow the click: the caret still moves
            },
          },
          view: (view) => new AnchorsController(view),
        }),
      ];
    },
  });
}
