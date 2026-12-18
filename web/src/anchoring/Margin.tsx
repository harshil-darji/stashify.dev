// OWNER: S07 anchoring-margin. Lays out ThreadCards beside their quotes (both/right margins),
// avoids overlap, draws hand-drawn connectors to the active quote; below 900px renders
// inline cards under the sentence; in 'marks' placement renders a small mark that opens a card.
//
// The margin is portalled into the text column itself, so card tops and quote tops share one
// coordinate space (the column) and scroll together with the text. Cards hang outside the
// column (left: 100% / right: 100%); the column must not clip overflow.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import type { Editor } from '@tiptap/react';
import { useStore } from '../lib/store';
import { noteSession, setActiveThought, type AnchorRect } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { ThreadCard } from '../threads/ThreadCard';
import { setThoughtStatus } from '../threads/actions';
import type { Thought } from '../../../shared/types';
import { anchorStore, requestMeasure } from './anchorStore';
import { isVisibleThought } from './compute';
import { paneStore } from '../panes/paneWidths';
import { ResizeHandle } from '../panes/ResizeHandle';
import {
  MARGIN_GUTTER,
  assignSides,
  connectorPath,
  layoutCards,
  resolveMode,
  type LayoutItem,
  type MarginSpace,
  type ResolvedMode,
  type Side,
} from './layout';
import './margin.css';

/** Vertical gap between stacked cards. */
export const CARD_GAP = 12;
/** A card sits a touch above its quote's line so their first lines align optically. */
const CARD_LIFT = 4;
/** Where the connector meets the card, from the card's top. */
const CARD_HOOK_Y = 15;
/** Height assumed for a card before it has been measured. */
const ESTIMATED_HEIGHT = 72;

const raf: (cb: () => void) => number =
  typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16) as unknown as number;
const caf: (h: number) => void =
  typeof cancelAnimationFrame === 'function' ? (h) => cancelAnimationFrame(h) : (h) => clearTimeout(h);

const RO: typeof ResizeObserver | undefined = typeof ResizeObserver === 'function' ? ResizeObserver : undefined;

/**
 * Buttons and links inside a card act on their own. Pressing one must not open the card first:
 * opening grows it (the reply box appears), the button slides out from under the pointer and the
 * click never lands.
 */
function isCardControl(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.('button, a[href], [role="menuitem"]');
}

function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}

/** Short, single-line version of a quote for labels. */
export function excerpt(quote: string, max = 60): string {
  const q = quote.replace(/\s+/g, ' ').trim();
  return q.length <= max ? q : `${q.slice(0, max - 1).trimEnd()}…`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/** Put the caret back at the end of a thread's quote. */
function focusQuote(editor: Editor | null, thoughtId: string | null): void {
  if (!editor || editor.isDestroyed) return;
  const a = thoughtId ? noteSession.get().anchors[thoughtId] : undefined;
  if (a) editor.chain().focus().setTextSelection(a.to).run();
  else editor.commands.focus();
}

// ---------- hooks ----------

function useColumn(columnRef: RefObject<HTMLElement | null>): HTMLElement | null {
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const pick = useCallback(() => {
    const el = columnRef.current;
    if (el) setColumn((p) => (p === el ? p : el));
    return !!el;
  }, [columnRef]);
  // A parent's ref is attached after its children's layout effects run, so look again once
  // passive effects run, and then on later frames until the column exists.
  useLayoutEffect(() => {
    pick();
  });
  useEffect(() => {
    if (pick()) return;
    let h = 0;
    const again = () => {
      if (!pick()) h = raf(again);
    };
    h = raf(again);
    return () => caf(h);
  });
  return column;
}

function readSpace(column: HTMLElement): MarginSpace {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const r = column.getBoundingClientRect();
  if (r.width === 0 && r.left === 0 && r.right === 0) {
    // No layout yet (or no layout engine): assume a centred column.
    const w = column.offsetWidth || 680;
    const side = Math.max(0, Math.round((vw - w) / 2));
    return { viewport: vw, left: side, right: side };
  }
  // An open chat drawer covers the right edge of the window: cards must stop where it starts.
  const drawer = document.querySelector<HTMLElement>('.chat-panel');
  const dr = drawer?.getBoundingClientRect();
  const rightEdge = dr && dr.width > 0 && dr.left < vw ? Math.min(vw, dr.left) : vw;
  return { viewport: vw, left: Math.round(r.left), right: Math.max(0, Math.round(rightEdge - r.right)) };
}

/** Free space beside the column, kept fresh on resize, sidebar changes and column resizes. */
function useMarginSpace(column: HTMLElement | null): MarginSpace {
  const [space, setSpace] = useState<MarginSpace>({ viewport: 1280, left: 300, right: 300 });
  const sidebarOpen = useStore(sessionStore, (s) => s.sidebarOpen);
  const chatOpen = useStore(noteSession, (s) => s.chatOpen);
  // A dragged pane moves the column or the chat's edge without resizing the window.
  const panes = useStore(paneStore, (s) => `${s.sidebar}:${s.chat}:${s.margin}`);
  useLayoutEffect(() => {
    if (!column) return;
    const read = () => {
      const next = readSpace(column);
      setSpace((p) => (p.viewport === next.viewport && p.left === next.left && p.right === next.right ? p : next));
    };
    read();
    // The sidebar slides; read again once it has settled.
    const late = setTimeout(read, 260);
    let frame = 0;
    const onResize = () => {
      if (frame) return;
      frame = raf(() => {
        frame = 0;
        read();
        requestMeasure();
      });
    };
    window.addEventListener('resize', onResize);
    const ro = RO ? new RO(onResize) : null;
    ro?.observe(column);
    return () => {
      clearTimeout(late);
      if (frame) caf(frame);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [column, sidebarOpen, chatOpen, panes]);
  return space;
}

/** Visible threads that currently find their quote, in reading order. */
function useAnchoredThoughts(): { thought: Thought; anchor: AnchorRect }[] {
  const thoughts = useStore(noteSession, (s) => s.thoughts);
  const anchors = useStore(noteSession, (s) => s.anchors);
  return useMemo(
    () =>
      thoughts
        .filter((t) => anchors[t.id])
        .map((t) => ({ thought: t, anchor: anchors[t.id] }))
        .sort((a, b) => a.anchor.top - b.anchor.top || a.anchor.from - b.anchor.from || a.thought.createdAt - b.thought.createdAt),
    [thoughts, anchors],
  );
}

/** Honour anchorStore.focusRequest: move keyboard focus into a thread's card once it exists. */
function useFocusRequests(root: () => ParentNode | null): void {
  const req = useStore(anchorStore, (s) => s.focusRequest);
  const done = useRef(0);
  useEffect(() => {
    if (!req || req.n === done.current) return;
    let tries = 0;
    let h = 0;
    const attempt = () => {
      const scope = root();
      const el = scope?.querySelector<HTMLElement>(`[data-margin-thought="${cssEscape(req.id)}"]`);
      if (el) {
        done.current = req.n;
        el.focus({ preventScroll: false });
      } else if (tries++ < 10) {
        h = raf(attempt);
      }
    };
    attempt();
    return () => caf(h);
  }, [req, root]);
}

// ---------- connector ----------

function Connector(props: { id: string; side: Side; quoteY: number; cardY: number }) {
  const { id, side, quoteY, cardY } = props;
  const pad = 10;
  const top = Math.min(quoteY, cardY) - pad;
  const height = Math.abs(cardY - quoteY) + pad * 2;
  const w = MARGIN_GUTTER;
  const qx = side === 'right' ? 3 : w - 3;
  const cx = side === 'right' ? w - 5 : 5;
  const { main, echo } = connectorPath(qx, quoteY - top, cx, cardY - top, id);
  return (
    <svg
      className={`margin-connector margin-connector--${side}`}
      style={{ top, height, width: w }}
      viewBox={`0 0 ${w} ${height}`}
      aria-hidden="true"
      focusable="false"
      data-testid="margin-connector"
    >
      <path className="margin-connector-echo" d={echo} pathLength={1} />
      <path className="margin-connector-line" d={main} pathLength={1} />
      <circle className="margin-connector-dot" cx={qx} cy={quoteY - top} r={2.1} />
    </svg>
  );
}

// ---------- desktop margin(s) ----------

function MarginCards(props: { column: HTMLElement; resolved: ResolvedMode; editor: Editor | null }) {
  const { column, resolved, editor } = props;
  const cards = useAnchoredThoughts();
  const activeId = useStore(noteSession, (s) => s.activeThoughtId);
  const positions = useStore(anchorStore, (s) => s.positions);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const slots = useRef(new Map<string, HTMLElement>());
  const placed = useRef(new Set<string>());
  const controlPress = useRef(false);

  const items: LayoutItem[] = cards.map(({ thought, anchor }) => ({
    id: thought.id,
    top: anchor.top - CARD_LIFT,
    height: heights[thought.id] ?? ESTIMATED_HEIGHT,
  }));
  const sides: Record<string, Side> =
    resolved.sides === 'both' ? assignSides(items, CARD_GAP) : Object.fromEntries(items.map((i) => [i.id, 'right' as Side]));
  const leftItems = items.filter((i) => sides[i.id] === 'left');
  const rightItems = items.filter((i) => sides[i.id] === 'right');
  const tops: Record<string, number> = {
    ...layoutCards(leftItems, leftItems.some((i) => i.id === activeId) ? activeId : null, CARD_GAP, 0),
    ...layoutCards(rightItems, rightItems.some((i) => i.id === activeId) ? activeId : null, CARD_GAP, 0),
  };
  // DOM (and so Tab) order follows the page: top to bottom, left before right on a tie.
  const ordered = [...cards].sort((a, b) => {
    const ta = tops[a.thought.id] ?? 0;
    const tb = tops[b.thought.id] ?? 0;
    return ta - tb || (sides[a.thought.id] === sides[b.thought.id] ? 0 : sides[a.thought.id] === 'left' ? -1 : 1);
  });

  // Measure card heights after every render; a change re-lays out before paint.
  useLayoutEffect(() => {
    let changed = false;
    const next: Record<string, number> = {};
    for (const { thought } of cards) {
      const el = slots.current.get(thought.id);
      if (!el) continue;
      const h = el.offsetHeight;
      next[thought.id] = h;
      if (heights[thought.id] !== h) changed = true;
    }
    if (changed || Object.keys(heights).length !== Object.keys(next).length) setHeights(next);
  });

  // Cards grow while text streams in, diagrams load, a reply box opens...
  useEffect(() => {
    if (!RO) return;
    const ro = new RO((entries) => {
      setHeights((prev) => {
        let next = prev;
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.marginThought;
          const h = (e.target as HTMLElement).offsetHeight;
          if (id && prev[id] !== h) {
            if (next === prev) next = { ...prev };
            next[id] = h;
          }
        }
        return next;
      });
    });
    slots.current.forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [cards]);

  // Newly shown cards appear in place; only later moves glide.
  useEffect(() => {
    const h = raf(() => {
      for (const { thought } of cards) {
        if (placed.current.has(thought.id)) continue;
        placed.current.add(thought.id);
        slots.current.get(thought.id)?.classList.add('is-placed');
      }
    });
    return () => caf(h);
  });

  // Publish the side each card ended up on (noteSession.anchors[id].side is part of the contract).
  useEffect(() => {
    const anchors = noteSession.get().anchors;
    let next: Record<string, AnchorRect> | null = null;
    for (const id of Object.keys(sides)) {
      const a = anchors[id];
      if (a && a.side !== sides[id]) {
        next ??= { ...anchors };
        next[id] = { ...a, side: sides[id] };
      }
    }
    if (next) noteSession.patch({ anchors: next });
  });

  const onSlotKeyDown = useCallback(
    (id: string) => (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setActiveThought(null);
      focusQuote(editor, id);
    },
    [editor],
  );

  const activeCard = activeId ? cards.find((c) => c.thought.id === activeId) : undefined;
  const activePos = activeId ? positions[activeId] : undefined;
  let connector: ReactElement | null = null;
  if (activeCard && activePos && tops[activeCard.thought.id] !== undefined) {
    const quoteY = activePos.lineBottom > activePos.lineTop ? (activePos.lineTop + activePos.lineBottom) / 2 : activePos.lineTop + 12;
    connector = (
      <Connector
        key={`${activeCard.thought.id}:${sides[activeCard.thought.id]}`}
        id={activeCard.thought.id}
        side={sides[activeCard.thought.id]}
        quoteY={quoteY}
        cardY={tops[activeCard.thought.id] + CARD_HOOK_Y}
      />
    );
  }


  return (
    <>
      {ordered.map(({ thought }) => {
        const id = thought.id;
        const side = sides[id];
        const active = id === activeId;
        const width = side === 'left' ? resolved.leftWidth : resolved.rightWidth;
        return (
          <div
            key={id}
            ref={(el) => {
              if (el) slots.current.set(id, el);
              else slots.current.delete(id);
            }}
            className={`margin-slot margin-slot--${side}${active ? ' is-active' : ''}${placed.current.has(id) ? ' is-placed' : ''}`}
            style={{ transform: `translate3d(0, ${Math.round(tops[id] ?? 0)}px, 0)`, width }}
            data-margin-thought={id}
            data-side={side}
            tabIndex={-1}
            role="group"
            aria-label={`Margin note on “${excerpt(thought.quote)}”`}
            onMouseDownCapture={(e) => {
              if (isCardControl(e.target)) {
                // The press also focuses the button; that focus must not open the card either.
                controlPress.current = true;
                setTimeout(() => (controlPress.current = false), 0);
                return;
              }
              if (noteSession.get().activeThoughtId !== id) setActiveThought(id);
            }}
            onFocusCapture={(e) => {
              if (controlPress.current) return;
              // Only focus arriving from outside opens the card. Focus moving within it (Escape
              // hands focus from the reply box to the card itself) must not reopen it.
              const from = e.relatedTarget as Node | null;
              if (from && e.currentTarget.contains(from)) return;
              if (noteSession.get().activeThoughtId !== id) setActiveThought(id);
            }}
            onKeyDown={onSlotKeyDown(id)}
          >
            <ThreadCard thought={thought} active={active} variant="margin" side={side} />
          </div>
        );
      })}
      {connector}
    </>
  );
}

// ---------- narrow screens: inline cards ----------

function InlineCards(props: { editor: Editor | null }) {
  const hosts = useStore(anchorStore, (s) => s.inlineHosts);
  const thoughts = useStore(noteSession, (s) => s.thoughts);
  const activeId = useStore(noteSession, (s) => s.activeThoughtId);
  const byId = useMemo(() => new Map(thoughts.map((t) => [t.id, t])), [thoughts]);
  return (
    <>
      {Object.entries(hosts).map(([key, host]) =>
        createPortal(
              <div className="margin-inline" role="group" aria-label="Margin notes for this paragraph">
                {host.thoughtIds.map((id) => {
                  const t = byId.get(id);
                  if (!t) return null;
                  return (
                    <div
                      key={id}
                      className={`margin-inline-slot${id === activeId ? ' is-active' : ''}`}
                      data-margin-thought={id}
                      tabIndex={-1}
                      onMouseDownCapture={(e) => {
                        if (isCardControl(e.target)) return;
                        if (noteSession.get().activeThoughtId !== id) setActiveThought(id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Escape' || e.defaultPrevented) return;
                        e.preventDefault();
                        setActiveThought(null);
                        focusQuote(props.editor, id);
                      }}
                    >
                      <ThreadCard thought={t} active={id === activeId} variant="inline" />
                    </div>
                  );
                })}
              </div>,
              host.el,
              key,
            ),
      )}
    </>
  );
}

// ---------- placement 'marks': popover ----------

function MarkPopover(props: { editor: Editor | null }) {
  const { editor } = props;
  const activeId = useStore(noteSession, (s) => s.activeThoughtId);
  const thought = useStore(noteSession, (s) => (s.activeThoughtId ? s.thoughts.find((t) => t.id === s.activeThoughtId) : undefined));
  const anchored = useStore(anchorStore, (s) => s.order);
  const floating = useRef<HTMLDivElement | null>(null);
  const visible = !!(thought && activeId && anchored.includes(activeId));

  // Marks are widgets the editor reuses; keep their pressed state in step with the active thread.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dom.querySelectorAll<HTMLElement>('.anchor-mark').forEach((m) => {
      const on = m.getAttribute('data-thought-id') === activeId;
      m.classList.toggle('is-active', on);
      m.setAttribute('aria-expanded', on ? 'true' : 'false');
      m.setAttribute('aria-label', on ? 'Close margin note' : 'Open margin note');
    });
  }, [editor, activeId, anchored]);

  useLayoutEffect(() => {
    const el = floating.current;
    if (!visible || !el || !editor || editor.isDestroyed || !activeId) return;
    const ref = editor.view.dom.querySelector<HTMLElement>(`.anchor-mark[data-thought-id="${cssEscape(activeId)}"]`);
    if (!ref) return;
    const update = () => {
      void computePosition(ref, el, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 })],
      }).then(({ x, y }) => {
        el.style.left = `${Math.round(x)}px`;
        el.style.top = `${Math.round(y)}px`;
        el.classList.add('is-placed');
      });
    };
    return autoUpdate(ref, el, update);
  }, [visible, editor, activeId, anchored]);

  useEffect(() => {
    if (!visible) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || floating.current?.contains(t) || t.closest?.('.anchor-mark') || t.closest?.('.ProseMirror')) return;
      setActiveThought(null);
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [visible]);

  if (!visible || !thought || typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={floating}
      className="margin-popover"
      role="dialog"
      aria-modal="false"
      aria-label={`Margin note on “${excerpt(thought.quote)}”`}
      data-margin-thought={thought.id}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        setActiveThought(null);
        focusQuote(editor, thought.id);
      }}
    >
      <ThreadCard thought={thought} active variant="popover" />
    </div>,
    document.body,
  );
}

// ---------- the margin bar: lost sentences, resolved toggle, always in view ----------

export function MarginFooter() {
  const detachedIds = useStore(noteSession, (s) => s.detached);
  const thoughts = useStore(noteSession, (s) => s.thoughts);
  const showResolved = useStore(anchorStore, (s) => s.showResolved);
  const [open, setOpen] = useState(false);
  const detached = useMemo(() => {
    const set = new Set(detachedIds);
    // A note dismissed a moment ago stays in the last anchoring pass until the next one runs.
    return thoughts.filter((t) => set.has(t.id) && isVisibleThought(t, showResolved));
  }, [detachedIds, thoughts, showResolved]);
  const resolvedCount = useMemo(() => thoughts.filter((t) => t.status === 'resolved' && !t.pinned).length, [thoughts]);

  useEffect(() => {
    if (detached.length === 0) setOpen(false);
  }, [detached.length]);

  if (detached.length === 0 && resolvedCount === 0) return null;
  const n = detached.length;
  return (
    <div className="margin-footer margin-bar-body" data-testid="margin-footer">
      {n > 0 && (
        <div className="margin-lost">
          <button
            type="button"
            className="margin-footer-btn"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            data-testid="margin-lost-toggle"
          >
            {n === 1 ? '1 note lost its sentence' : `${n} notes lost their sentence`}
          </button>
          {open && (
            <div className="margin-lost-panel">
              <p className="margin-lost-hint">If the words come back, so do their notes.</p>
              <ul className="margin-lost-list">
                {detached.map((t) => (
                  <li key={t.id} className="margin-lost-item">
                    <span className="margin-lost-quote">“{excerpt(t.quote, 90)}”</span>
                    <button
                      type="button"
                      className="margin-footer-btn margin-footer-btn--quiet"
                      onClick={() => void setThoughtStatus(t.id, 'dismissed')}
                      aria-label={`Dismiss the note on “${excerpt(t.quote, 40)}”`}
                    >
                      Dismiss
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="margin-footer-btn"
                onClick={() => {
                  for (const t of detached) void setThoughtStatus(t.id, 'dismissed');
                  setOpen(false);
                }}
                data-testid="margin-lost-dismiss-all"
              >
                Dismiss all
              </button>
            </div>
          )}
        </div>
      )}
      {resolvedCount > 0 && (
        <button
          type="button"
          className="margin-footer-btn"
          aria-pressed={showResolved}
          onClick={() => anchorStore.patch({ showResolved: !showResolved })}
          data-testid="margin-resolved-toggle"
        >
          {showResolved ? 'Hide resolved' : `Show resolved (${resolvedCount})`}
        </button>
      )}
    </div>
  );
}

/** Where the bar sits: the top of the right margin, or a corner on narrow screens. */
function useBarPlace(column: HTMLElement, resolved: ResolvedMode): CSSProperties {
  const [left, setLeft] = useState<number | null>(null);
  const inMargin = resolved.mode === 'margin';
  const panes = useStore(paneStore, (s) => `${s.sidebar}:${s.chat}:${s.margin}`);
  useLayoutEffect(() => {
    if (!inMargin) return;
    const read = () => setLeft(Math.round(column.getBoundingClientRect().right + MARGIN_GUTTER));
    read();
    const ro = RO ? new RO(read) : null;
    ro?.observe(column);
    window.addEventListener('resize', read);
    // The sheet slides when the chat opens or the placement changes.
    document.addEventListener('transitionend', read);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', read);
      document.removeEventListener('transitionend', read);
    };
  }, [column, inMargin, panes]);
  if (!inMargin) return {};
  return { left: left ?? undefined, width: resolved.rightWidth };
}

/**
 * The margin's own controls, pinned in view: how many notes lost their sentence and the
 * resolved toggle. They used to sit under the last card, far below where you write.
 */
export function MarginBar(props: { column: HTMLElement; resolved: ResolvedMode }) {
  const place = useBarPlace(props.column, props.resolved);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={`margin-bar margin-bar--${props.resolved.mode === 'margin' ? 'margin' : 'corner'}`}
      style={place}
      data-testid="margin-bar"
      role="region"
      aria-label="Margin notes"
    >
      <MarginFooter />
    </div>,
    document.body,
  );
}

/** A grip down the outer edge of the right margin: drag it to make the cards wider or narrower. */
export function MarginResize(props: { column: HTMLElement; resolved: ResolvedMode }) {
  const place = useBarPlace(props.column, props.resolved);
  if (typeof document === 'undefined' || props.resolved.mode !== 'margin' || place.left === undefined) return null;
  const edge = Number(place.left) + props.resolved.rightWidth;
  return createPortal(
    <div className="margin-resize" style={{ left: edge }}>
      <ResizeHandle pane="margin" grows="right" />
    </div>,
    document.body,
  );
}

// ---------- the margin ----------

export function Margin(props: { columnRef: RefObject<HTMLElement | null> }) {
  const column = useColumn(props.columnRef);
  const placement = useStore(sessionStore, (s) => s.prefs.placement);
  const editor = useStore(noteSession, (s) => s.editor);
  const activeId = useStore(noteSession, (s) => s.activeThoughtId);
  const space = useMarginSpace(column);
  const cardMax = useStore(paneStore, (s) => s.margin);
  const resolved = resolveMode(placement, space, cardMax);
  const layerRef = useRef<HTMLElement | null>(null);

  // Tell the anchors extension where the column is and how threads are shown.
  useLayoutEffect(() => {
    if (!column) return;
    column.classList.add('margin-host');
    anchorStore.patch({ column });
    return () => {
      column.classList.remove('margin-host');
      if (anchorStore.get().column === column) anchorStore.patch({ column: null });
    };
  }, [column]);

  useLayoutEffect(() => {
    if (anchorStore.get().mode !== resolved.mode) anchorStore.patch({ mode: resolved.mode });
  }, [resolved.mode]);

  // Web fonts change line breaks: measure again once they are in.
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
    let alive = true;
    void fonts?.ready.then(() => {
      if (alive) requestMeasure();
    });
    return () => {
      alive = false;
    };
  }, [column]);

  // Bring an activated quote into view if it is off screen (e.g. activated from the keyboard).
  useEffect(() => {
    if (!activeId || !editor || editor.isDestroyed) return;
    const h = raf(() => {
      if (editor.isDestroyed) return;
      const el = editor.view.dom.querySelector<HTMLElement>(`.anchor[data-thought-id="${cssEscape(activeId)}"]`);
      if (!el || typeof el.getBoundingClientRect !== 'function') return;
      const r = el.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) return;
      if (r.bottom < 0 || r.top > window.innerHeight) {
        el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    });
    return () => caf(h);
  }, [activeId, editor]);

  const root = useCallback((): ParentNode | null => (typeof document === 'undefined' ? null : document), []);
  useFocusRequests(root);

  if (!column) return null;
  const mode = resolved.mode;
  return (
    <>
      {createPortal(
        <aside
          ref={layerRef}
          className={`margin-layer margin-layer--${mode}${mode === 'margin' ? ` margin-layer--${resolved.sides}` : ''}`}
          aria-label="Margin notes"
          data-testid="margin"
          data-mode={mode}
          style={{ ['--margin-gutter' as string]: `${MARGIN_GUTTER}px` }}
        >
          {mode === 'margin' && <MarginCards column={column} resolved={resolved} editor={editor} />}
        </aside>,
        column,
      )}
      <MarginBar column={column} resolved={resolved} />
      <MarginResize column={column} resolved={resolved} />
      {mode === 'inline' && <InlineCards editor={editor} />}
      {mode === 'marks' && <MarkPopover editor={editor} />}
    </>
  );
}
