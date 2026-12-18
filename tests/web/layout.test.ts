// @vitest-environment jsdom
// OWNER: S07 anchoring-margin. Pure layout (stacking, sides, modes, connector) plus the anchors
// extension driven headlessly: decorations, active wash, detach/return on undo, block-id hints,
// inline hosts and marks. The Margin component is rendered with a stand-in ThreadCard.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, useRef, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

vi.mock('../../web/src/threads/ThreadCard', () => ({
  ThreadCard: (p: { thought: { id: string; quote: string }; active: boolean; variant: string; side?: string }) =>
    createElement(
      'div',
      { 'data-testid': 'thread', 'data-variant': p.variant, 'data-active': String(p.active), 'data-side': p.side ?? '' },
      p.thought.quote,
    ),
}));
vi.mock('../../web/src/threads/actions', () => ({
  setThoughtStatus: vi.fn(async () => {}),
  togglePin: vi.fn(async () => {}),
}));

import {
  assignSides,
  connectorPath,
  hashSeed,
  layoutCards,
  resolveMode,
  BOTH_FROM,
  INLINE_BELOW,
  type LayoutItem,
} from '../../web/src/anchoring/layout';
import { anchorsExtension, anchorsKey, flushAnchors, stepThread } from '../../web/src/anchoring/anchorsExtension';
import { anchorStore } from '../../web/src/anchoring/anchorStore';
import { computeAnchors, isVisibleThought } from '../../web/src/anchoring/compute';
import { Margin } from '../../web/src/anchoring/Margin';
import { noteSession, initialNoteSession, setActiveThought } from '../../web/src/state/noteSession';
import { sessionStore } from '../../web/src/state/session';
import { DEFAULT_PREFS, type Thought } from '../../shared/types';
import { setThoughtStatus } from '../../web/src/threads/actions';

// ---------- helpers ----------

function overlaps(items: LayoutItem[], tops: Record<string, number>, gap: number): boolean {
  const s = [...items].sort((a, b) => tops[a.id] - tops[b.id]);
  for (let i = 1; i < s.length; i++) {
    if (tops[s[i].id] < tops[s[i - 1].id] + s[i - 1].height + gap - 1e-9) return true;
  }
  return false;
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

let tid = 0;
function thought(quote: string, extra: Partial<Thought> = {}): Thought {
  tid += 1;
  return {
    id: `t${tid}`,
    noteId: 'n1',
    kind: 'question',
    status: 'open',
    pinned: false,
    origin: 'read',
    quote,
    blockId: null,
    occurrence: 0,
    personaId: null,
    personaVersionId: null,
    createdAt: tid,
    updatedAt: tid,
    messages: [],
    ...extra,
  };
}

// A tiny stand-in for UniqueID so blocks carry the `blockId` attribute the anchoring uses as a hint.
const BlockIds = Extension.create({
  name: 'testBlockIds',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute('data-block-id'),
            renderHTML: (a: Record<string, unknown>) => (a.blockId ? { 'data-block-id': String(a.blockId) } : {}),
          },
        },
      },
    ];
  },
});

const FACT = 'The Great Wall of China is the only human structure visible from the Moon with the naked eye.';

function makeEditor(html: string): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({ element: el, extensions: [StarterKit, BlockIds, anchorsExtension()], content: html });
}

function anchorEls(editor: Editor): HTMLElement[] {
  return [...editor.view.dom.querySelectorAll<HTMLElement>('.anchor')];
}

function resetStores() {
  noteSession.set({ ...initialNoteSession });
  anchorStore.patch({ mode: 'margin', showResolved: false, column: null, positions: {}, order: [], inlineHosts: {}, focusRequest: null });
}

// ---------- pure layout ----------

describe('layoutCards', () => {
  it('returns desired tops when nothing collides', () => {
    const items = [
      { id: 'a', top: 0, height: 50 },
      { id: 'b', top: 100, height: 50 },
    ];
    expect(layoutCards(items, null)).toEqual({ a: 0, b: 100 });
  });

  it('pushes later cards down in reading order with the gap', () => {
    const items = [
      { id: 'a', top: 0, height: 80 },
      { id: 'b', top: 10, height: 40 },
      { id: 'c', top: 20, height: 40 },
    ];
    expect(layoutCards(items, null, 12)).toEqual({ a: 0, b: 92, c: 144 });
  });

  it('pins the active card and pushes the others up and down around it', () => {
    const items = [
      { id: 'a', top: 100, height: 60 },
      { id: 'b', top: 120, height: 60 },
      { id: 'c', top: 130, height: 60 },
    ];
    const out = layoutCards(items, 'b', 12);
    expect(out.b).toBe(120);
    expect(out.a).toBe(120 - 12 - 60);
    expect(out.c).toBe(120 + 60 + 12);
  });

  it('never goes above minTop; then the stack is pushed back down without overlaps', () => {
    const items = [
      { id: 'a', top: 0, height: 100 },
      { id: 'b', top: 10, height: 100 },
    ];
    const out = layoutCards(items, 'b', 12, 0);
    expect(out.a).toBe(0);
    expect(out.b).toBe(112);
    expect(overlaps(items, out, 12)).toBe(false);
  });

  it('has no overlaps, keeps the active card pinned when feasible, and is stable (randomised)', () => {
    const r = rng(7);
    for (let round = 0; round < 200; round++) {
      const n = 1 + Math.floor(r() * 14);
      const items: LayoutItem[] = Array.from({ length: n }, (_, i) => ({
        id: `c${i}`,
        top: 2000 + Math.floor(r() * 900),
        height: 20 + Math.floor(r() * 160),
      }));
      const active = r() < 0.6 ? items[Math.floor(r() * n)].id : null;
      const out = layoutCards(items, active, 12);
      expect(overlaps(items, out, 12)).toBe(false);
      if (active) expect(out[active]).toBe(items.find((i) => i.id === active)!.top);
      // equal input -> equal output, regardless of the order the items arrive in
      expect(layoutCards([...items].reverse(), active, 12)).toEqual(out);
      expect(layoutCards(items.map((i) => ({ ...i })), active, 12)).toEqual(out);
    }
  });

  it('breaks ties on equal tops by id (two threads on one sentence)', () => {
    const items = [
      { id: 'z', top: 40, height: 30 },
      { id: 'a', top: 40, height: 30 },
    ];
    expect(layoutCards(items, null, 10)).toEqual({ a: 40, z: 80 });
  });

  it('treats bad heights as zero and handles an empty list', () => {
    expect(layoutCards([], 'x')).toEqual({});
    const out = layoutCards([{ id: 'a', top: 5, height: Number.NaN }, { id: 'b', top: 5, height: 10 }], null, 4);
    expect(out).toEqual({ a: 5, b: 9 });
  });
});

describe('assignSides', () => {
  it('puts a card on the left when it fits at its desired top, otherwise on the right', () => {
    const items = [
      { id: 'a', top: 0, height: 100 },
      { id: 'b', top: 50, height: 40 }, // collides with a on the left
      { id: 'c', top: 120, height: 40 }, // fits on the left again
    ];
    expect(assignSides(items, 12)).toEqual({ a: 'left', b: 'right', c: 'left' });
  });
});

describe('resolveMode', () => {
  const wide = { viewport: 1400, left: 360, right: 360 };
  it('uses both margins only when placement is both, the window is wide and there is room', () => {
    expect(resolveMode('both', wide)).toMatchObject({ mode: 'margin', sides: 'both' });
    expect(resolveMode('right', wide)).toMatchObject({ mode: 'margin', sides: 'right', leftWidth: 0 });
    expect(resolveMode('both', { viewport: BOTH_FROM - 1, left: 300, right: 300 })).toMatchObject({ mode: 'margin', sides: 'right' });
  });
  it('goes inline below the breakpoint or when the right margin has no room', () => {
    expect(resolveMode('both', { viewport: INLINE_BELOW - 1, left: 300, right: 300 }).mode).toBe('inline');
    expect(resolveMode('right', { viewport: 1000, left: 160, right: 160 }).mode).toBe('inline');
  });
  it('marks placement wins at every width', () => {
    expect(resolveMode('marks', wide).mode).toBe('marks');
    expect(resolveMode('marks', { viewport: 400, left: 0, right: 0 }).mode).toBe('marks');
  });
  it('sizes cards to the room available, capped', () => {
    const r = resolveMode('right', { viewport: 1280, left: 300, right: 300 });
    expect(r.rightWidth).toBeGreaterThanOrEqual(200);
    expect(r.rightWidth).toBeLessThanOrEqual(264);
    expect(r.rightWidth).toBeLessThanOrEqual(300 - 40 - 16);
  });
  it('lets the person widen the cards up to the room there is, never below the minimum', () => {
    const roomy = { viewport: 1600, left: 500, right: 500 };
    expect(resolveMode('right', roomy, 380).rightWidth).toBe(380);
    expect(resolveMode('right', roomy, 600).rightWidth).toBe(500 - 40 - 16);
    expect(resolveMode('right', roomy, 120).rightWidth).toBe(200);
    expect(resolveMode('both', roomy, 320)).toMatchObject({ sides: 'both', leftWidth: 320, rightWidth: 320 });
  });
});

describe('connectorPath', () => {
  it('is deterministic per thread id and differs between threads', () => {
    const a1 = connectorPath(3, 10, 27, 40, 'thread-a');
    const a2 = connectorPath(3, 10, 27, 40, 'thread-a');
    const b = connectorPath(3, 10, 27, 40, 'thread-b');
    expect(a1).toEqual(a2);
    expect(a1.main).not.toBe(b.main);
    expect(hashSeed('thread-a')).toBe(hashSeed('thread-a'));
  });
  it('is a single cubic that starts and ends near the given points', () => {
    const { main, echo } = connectorPath(3, 10, 27, 40, 'x');
    expect(main).toMatch(/^M-?[\d.]+ -?[\d.]+ C(-?[\d.]+ -?[\d.]+ ){2}-?[\d.]+ -?[\d.]+$/);
    expect(echo.startsWith('M')).toBe(true);
    const nums = main.match(/-?[\d.]+/g)!.map(Number);
    expect(Math.abs(nums[0] - 3)).toBeLessThan(1.5);
    expect(Math.abs(nums[1] - 10)).toBeLessThan(1.5);
    expect(Math.abs(nums[6] - 27)).toBeLessThan(1.5);
    expect(Math.abs(nums[7] - 40)).toBeLessThan(1.5);
  });
});

// ---------- extension, headless ----------

describe('anchors extension', () => {
  let editor: Editor;
  beforeEach(() => resetStores());
  afterEach(() => {
    editor?.destroy();
    document.body.innerHTML = '';
  });

  it('underlines the quote, and the active thread gets the wash', () => {
    editor = makeEditor(`<p data-block-id="b1">Intro sentence here. ${FACT} After.</p>`);
    const t = thought(FACT, { blockId: 'b1' });
    noteSession.patch({ thoughts: [t] });
    flushAnchors(editor);
    const els = anchorEls(editor);
    expect(els).toHaveLength(1);
    expect(els[0].textContent).toBe(FACT);
    expect(els[0].getAttribute('data-thought-id')).toBe(t.id);
    expect(els[0].classList.contains('is-active')).toBe(false);
    expect(noteSession.get().anchors[t.id]).toMatchObject({ thoughtId: t.id });
    expect(noteSession.get().detached).toEqual([]);

    setActiveThought(t.id);
    flushAnchors(editor);
    expect(editor.view.dom.querySelector('.anchor.is-active')?.textContent).toBe(FACT);
  });

  it('matches through whitespace and curly-quote differences', () => {
    editor = makeEditor('<p>x</p>');
    editor.commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'She said \u201Cit\u2019s \u00A0 fine\u201D and left.' }] }],
    });
    noteSession.patch({ thoughts: [thought('She said "it\'s fine" and left.')] });
    flushAnchors(editor);
    expect(anchorEls(editor).map((e) => e.textContent).join('')).toBe('She said \u201Cit\u2019s \u00A0 fine\u201D and left.');
  });

  it('detaches a thread when its sentence is rewritten and brings it back on undo', () => {
    editor = makeEditor(`<p>${FACT}</p><p>Second paragraph stays.</p>`);
    const t = thought(FACT);
    noteSession.patch({ thoughts: [t] });
    flushAnchors(editor);
    expect(anchorEls(editor)).toHaveLength(1);

    // Rewrite: replace "Moon" with "Mars" by a real transaction (undoable).
    const text = editor.state.doc.textContent;
    const at = text.indexOf('Moon') + 1; // +1 for the paragraph's opening token
    editor.commands.insertContentAt({ from: at, to: at + 4 }, 'Mars');
    flushAnchors(editor);
    expect(anchorEls(editor)).toHaveLength(0);
    expect(noteSession.get().detached).toEqual([t.id]);
    expect(noteSession.get().anchors[t.id]).toBeUndefined();

    editor.commands.undo();
    flushAnchors(editor);
    expect(anchorEls(editor)).toHaveLength(1);
    expect(noteSession.get().detached).toEqual([]);
    expect(noteSession.get().anchors[t.id]).toBeDefined();
  });

  it('keeps decorations glued to the text between passes (mapping)', () => {
    editor = makeEditor(`<p>${FACT}</p>`);
    noteSession.patch({ thoughts: [thought(FACT)] });
    flushAnchors(editor);
    editor.commands.insertContentAt(1, 'Note: ');
    // no flush: the mapped decoration still covers exactly the quote
    expect(anchorEls(editor).map((e) => e.textContent).join('')).toBe(FACT);
  });

  it('uses the block id hint and the stored occurrence for repeated sentences', () => {
    editor = makeEditor('<p data-block-id="a">Same words. Same words.</p><p data-block-id="b">Same words. Same words.</p>');
    const t = thought('Same words.', { blockId: 'b', occurrence: 1 });
    noteSession.patch({ thoughts: [t] });
    flushAnchors(editor);
    const st = anchorsKey.getState(editor.state)!;
    expect(st.ranges).toHaveLength(1);
    const r = st.ranges[0];
    expect(r.blockId).toBe('b');
    const blockB = editor.state.doc.child(1);
    const startOfB = editor.state.doc.child(0).nodeSize; // position before block b
    expect(r.from).toBe(startOfB + 1 + 'Same words. '.length);
    expect(editor.state.doc.textBetween(r.from, r.to)).toBe('Same words.');
    expect(blockB.attrs.blockId).toBe('b');
  });

  it('falls back to the nearest block when the hinted block lost the quote', () => {
    editor = makeEditor(
      '<p data-block-id="a">Look here.</p><p data-block-id="b">x</p><p data-block-id="c">x</p><p data-block-id="d">x</p><p data-block-id="e">Look here.</p><p data-block-id="f">x</p>',
    );
    const t = thought('Look here.', { blockId: 'e' });
    noteSession.patch({ thoughts: [t] });
    flushAnchors(editor);
    expect(anchorsKey.getState(editor.state)!.ranges[0].blockId).toBe('e');
    // Remove it from e: the nearest remaining copy is in a.
    const blocks: number[] = [];
    editor.state.doc.forEach((_n, off) => blocks.push(off));
    const ePos = blocks[4];
    editor.commands.insertContentAt({ from: ePos + 1, to: ePos + 1 + 'Look here.'.length }, 'Gone.');
    flushAnchors(editor);
    expect(anchorsKey.getState(editor.state)!.ranges[0].blockId).toBe('a');
  });

  it('hides resolved and dismissed threads; pinned or "show resolved" bring resolved back', () => {
    const open = thought('Alpha.');
    const resolved = thought('Beta.', { status: 'resolved' });
    const pinned = thought('Gamma.', { status: 'resolved', pinned: true });
    const dismissed = thought('Delta.', { status: 'dismissed', pinned: true });
    expect([open, resolved, pinned, dismissed].map((t) => isVisibleThought(t, false))).toEqual([true, false, true, false]);
    expect(isVisibleThought(resolved, true)).toBe(true);

    editor = makeEditor('<p>Alpha. Beta. Gamma. Delta.</p>');
    noteSession.patch({ thoughts: [open, resolved, pinned, dismissed] });
    flushAnchors(editor);
    expect(anchorEls(editor).map((e) => e.textContent)).toEqual(['Alpha.', 'Gamma.']);
    anchorStore.patch({ showResolved: true });
    flushAnchors(editor);
    expect(anchorEls(editor).map((e) => e.textContent)).toEqual(['Alpha.', 'Beta.', 'Gamma.']);
  });

  it('computeAnchors lists missing quotes as detached and orders ranges by position', () => {
    editor = makeEditor('<p>One two. Three four.</p>');
    const a = thought('Three four.');
    const b = thought('One two.');
    const c = thought('Never written.');
    const pass = computeAnchors(editor.state.doc, [a, b, c]);
    expect(pass.ranges.map((r) => r.thoughtId)).toEqual([b.id, a.id]);
    expect(pass.detached).toEqual([c.id]);
  });

  it('a click on an underline activates its thread; a click elsewhere lets it go', () => {
    editor = makeEditor(`<p>Plain start. ${FACT}</p>`);
    const t = thought(FACT);
    noteSession.patch({ thoughts: [t] });
    flushAnchors(editor);
    const plugin = anchorsKey.get(editor.state)!;
    const click = (target: EventTarget) =>
      plugin.props.handleClick!.call(plugin, editor.view, 1, { target } as unknown as MouseEvent);
    expect(click(anchorEls(editor)[0])).toBe(false); // caret still moves
    expect(noteSession.get().activeThoughtId).toBe(t.id);
    click(editor.view.dom.querySelector('p')!);
    expect(noteSession.get().activeThoughtId).toBeNull();
  });

  it('inline mode puts a host after the anchored paragraph and registers it', () => {
    editor = makeEditor(`<p data-block-id="p1">${FACT} Also this.</p><p data-block-id="p2">Next paragraph.</p>`);
    const t1 = thought(FACT, { blockId: 'p1' });
    const t2 = thought('Also this.', { blockId: 'p1' });
    noteSession.patch({ thoughts: [t1, t2] });
    anchorStore.patch({ mode: 'inline' });
    flushAnchors(editor);
    const host = editor.view.dom.querySelector<HTMLElement>('.anchor-inline')!;
    expect(host).toBeTruthy();
    expect(host.getAttribute('contenteditable')).toBe('false');
    expect(host.previousElementSibling?.tagName).toBe('P');
    expect(host.nextElementSibling?.textContent).toBe('Next paragraph.');
    const hosts = Object.values(anchorStore.get().inlineHosts);
    expect(hosts).toHaveLength(1);
    expect(hosts[0].el).toBe(host);
    expect(hosts[0].thoughtIds).toEqual([t1.id, t2.id]);

    anchorStore.patch({ mode: 'margin' });
    flushAnchors(editor);
    expect(editor.view.dom.querySelector('.anchor-inline')).toBeNull();
    expect(Object.keys(anchorStore.get().inlineHosts)).toHaveLength(0);
  });

  it('marks mode adds a ring after the quote that opens and closes the thread', () => {
    editor = makeEditor(`<p>${FACT} Tail.</p>`);
    const t = thought(FACT);
    noteSession.patch({ thoughts: [t] });
    anchorStore.patch({ mode: 'marks' });
    flushAnchors(editor);
    const mark = editor.view.dom.querySelector<HTMLButtonElement>('.anchor-mark')!;
    expect(mark).toBeTruthy();
    expect(mark.getAttribute('aria-label')).toBe('Open margin note');
    expect(mark.previousElementSibling?.classList.contains('anchor')).toBe(true);
    mark.click();
    expect(noteSession.get().activeThoughtId).toBe(t.id);
    expect(anchorStore.get().focusRequest?.id).toBe(t.id);
    mark.click();
    expect(noteSession.get().activeThoughtId).toBeNull();
  });

  it('Mod-Alt-ArrowDown/Up steps through anchored threads and asks for card focus', () => {
    editor = makeEditor('<p>First one. Second one. Third one.</p>');
    const a = thought('First one.');
    const b = thought('Second one.');
    const c = thought('Third one.');
    noteSession.patch({ thoughts: [c, a, b] });
    flushAnchors(editor);
    editor.commands.setTextSelection(1);
    expect(stepThread(editor, 1)).toBe(true);
    expect(noteSession.get().activeThoughtId).toBe(a.id);
    expect(stepThread(editor, 1)).toBe(true);
    expect(noteSession.get().activeThoughtId).toBe(b.id);
    expect(stepThread(editor, 1)).toBe(true);
    expect(noteSession.get().activeThoughtId).toBe(c.id);
    expect(stepThread(editor, 1)).toBe(false);
    expect(stepThread(editor, -1)).toBe(true);
    expect(noteSession.get().activeThoughtId).toBe(b.id);
    expect(anchorStore.get().focusRequest?.id).toBe(b.id);
  });

  it('does not add history entries for its own passes', () => {
    editor = makeEditor(`<p>${FACT}</p>`);
    noteSession.patch({ thoughts: [thought(FACT)] });
    flushAnchors(editor);
    setActiveThought(noteSession.get().thoughts[0].id);
    flushAnchors(editor);
    expect(editor.can().undo()).toBe(false);
  });
});

// ---------- Margin component ----------

describe('Margin', () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const heightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get');

  beforeEach(() => {
    resetStores();
    heightSpy.mockImplementation(function (this: HTMLElement) {
      return this.classList?.contains('margin-slot') ? 90 : 600;
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    host = document.createElement('div');
    document.body.appendChild(host);
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
    sessionStore.patch({ prefs: DEFAULT_PREFS });
  });

  function Page() {
    const ref = useRef<HTMLDivElement | null>(null);
    return createElement('div', { ref, className: 'column', 'data-testid': 'column' }, createElement(Margin, { columnRef: ref }));
  }

  function mount(): HTMLElement {
    act(() => {
      root = createRoot(host);
      root.render(createElement(Page));
    });
    return host.querySelector<HTMLElement>('[data-testid="column"]')!;
  }

  function setAnchors(list: { t: Thought; top: number }[]) {
    act(() => {
      noteSession.patch({
        thoughts: list.map((x) => x.t),
        anchors: Object.fromEntries(
          list.map((x, i) => [x.t.id, { thoughtId: x.t.id, from: i * 10 + 1, to: i * 10 + 5, top: x.top, side: 'right' as const }]),
        ),
      });
      anchorStore.patch({
        positions: Object.fromEntries(
          list.map((x, i) => [x.t.id, { thoughtId: x.t.id, from: i * 10 + 1, to: i * 10 + 5, lineTop: x.top, lineBottom: x.top + 28 }]),
        ),
        order: list.map((x) => x.t.id),
      });
    });
  }

  const slotTop = (el: Element) => Number(/translate3d\([^,]+,\s*(-?\d+)px/.exec((el as HTMLElement).style.transform)![1]);

  it('portals into the column, marks it as the margin host and lists cards without overlap', () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, placement: 'right' } });
    const column = mount();
    expect(column.classList.contains('margin-host')).toBe(true);
    expect(anchorStore.get().column).toBe(column);
    const a = thought('A.');
    const b = thought('B.');
    const c = thought('C.');
    setAnchors([
      { t: a, top: 100 },
      { t: b, top: 110 },
      { t: c, top: 400 },
    ]);
    const slots = [...column.querySelectorAll('.margin-slot')];
    expect(slots.map((s) => s.getAttribute('data-margin-thought'))).toEqual([a.id, b.id, c.id]);
    expect(slots.every((s) => s.getAttribute('data-side') === 'right')).toBe(true);
    const tops = slots.map(slotTop);
    expect(tops[1] - tops[0]).toBeGreaterThanOrEqual(90 + 12);
    expect(tops[2]).toBe(400 - 4);
    expect(column.querySelectorAll('[data-testid="thread"][data-variant="margin"]')).toHaveLength(3);
  });

  it('pins the active card at its quote and draws a connector to it', () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, placement: 'right' } });
    const column = mount();
    const a = thought('A.');
    const b = thought('B.');
    setAnchors([
      { t: a, top: 100 },
      { t: b, top: 110 },
    ]);
    expect(column.querySelector('[data-testid="margin-connector"]')).toBeNull();
    act(() => setActiveThought(b.id));
    const slotB = column.querySelector(`[data-margin-thought="${b.id}"]`)!;
    const slotA = column.querySelector(`[data-margin-thought="${a.id}"]`)!;
    expect(slotTop(slotB)).toBe(110 - 4);
    expect(slotTop(slotA)).toBeLessThanOrEqual(110 - 4 - 12 - 90);
    expect(slotB.classList.contains('is-active')).toBe(true);
    expect(slotB.querySelector('[data-testid="thread"]')!.getAttribute('data-active')).toBe('true');
    const svg = column.querySelector('[data-testid="margin-connector"]')!;
    expect(svg).toBeTruthy();
    expect(svg.querySelectorAll('path')).toHaveLength(2);
  });

  it('with placement both on a wide window, uses the left margin when a card fits there', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });
    const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1600 });
    try {
      sessionStore.patch({ prefs: { ...DEFAULT_PREFS, placement: 'both' } });
      const column = mount();
      const a = thought('A.');
      const b = thought('B.');
      setAnchors([
        { t: a, top: 100 },
        { t: b, top: 120 },
      ]);
      const sides = [...column.querySelectorAll('.margin-slot')].map((s) => s.getAttribute('data-side'));
      expect(sides).toEqual(['left', 'right']);
      expect(column.querySelector('.margin-layer')!.className).toContain('margin-layer--both');
      // the side is published back into noteSession.anchors
      expect(noteSession.get().anchors[a.id].side).toBe('left');
    } finally {
      if (cw) Object.defineProperty(document.documentElement, 'clientWidth', cw);
    }
  });

  it('placement marks renders no margin cards (the popover opens from a mark)', () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, placement: 'marks' } });
    const column = mount();
    expect(anchorStore.get().mode).toBe('marks');
    setAnchors([{ t: thought('A.'), top: 100 }]);
    expect(column.querySelector('.margin-slot')).toBeNull();
    expect(column.querySelector('.margin-layer--marks')).toBeTruthy();
  });

  it('renders inline cards into the hosts the editor provides', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 412 });
    try {
      mount();
      expect(anchorStore.get().mode).toBe('inline');
      const t = thought('A.');
      const hostEl = document.createElement('div');
      document.body.appendChild(hostEl);
      act(() => {
        noteSession.patch({ thoughts: [t] });
        anchorStore.patch({ inlineHosts: { k: { el: hostEl, thoughtIds: [t.id] } } });
      });
      const card = hostEl.querySelector('[data-testid="thread"]')!;
      expect(card.getAttribute('data-variant')).toBe('inline');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    }
  });

  it('margin bar: counts lost sentences, lists them, and dismisses all', () => {
    mount();
    const lost1 = thought('Gone one.');
    const lost2 = thought('Gone two.');
    const done = thought('Done.', { status: 'resolved' });
    act(() => noteSession.patch({ thoughts: [lost1, lost2, done], detached: [lost1.id, lost2.id] }));
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="margin-lost-toggle"]')!;
    expect(toggle.textContent).toBe('2 notes lost their sentence');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    act(() => toggle.click());
    expect(document.body.querySelectorAll('.margin-lost-item')).toHaveLength(2);
    act(() => document.body.querySelector<HTMLButtonElement>('[data-testid="margin-lost-dismiss-all"]')!.click());
    expect(setThoughtStatus).toHaveBeenCalledWith(lost1.id, 'dismissed');
    expect(setThoughtStatus).toHaveBeenCalledWith(lost2.id, 'dismissed');

    const bar = document.body.querySelector<HTMLElement>('[data-testid="margin-bar"]')!;
    expect(bar.parentElement).toBe(document.body);
    expect(bar.className).toContain('margin-bar--margin');

    const resolvedToggle = document.body.querySelector<HTMLButtonElement>('[data-testid="margin-resolved-toggle"]')!;
    expect(resolvedToggle.textContent).toBe('Show resolved (1)');
    act(() => resolvedToggle.click());
    expect(anchorStore.get().showResolved).toBe(true);
  });

  it('margin bar: a lost note just dismissed stops counting before the next anchoring pass', () => {
    mount();
    const gone = thought('Gone.', { status: 'dismissed' });
    const lost = thought('Lost.');
    act(() => noteSession.patch({ thoughts: [gone, lost], detached: [gone.id, lost.id] }));
    expect(document.body.querySelector('[data-testid="margin-lost-toggle"]')!.textContent).toBe('1 note lost its sentence');
    act(() => noteSession.patch({ thoughts: [gone, { ...lost, status: 'dismissed' }] }));
    expect(document.body.querySelector('[data-testid="margin-lost-toggle"]')).toBeNull();
  });

  it('margin bar: on narrow screens it sits in the corner', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 412 });
    try {
      mount();
      act(() => noteSession.patch({ thoughts: [thought('Done.', { status: 'resolved' })] }));
      const bar = document.body.querySelector<HTMLElement>('[data-testid="margin-bar"]')!;
      expect(bar.className).toContain('margin-bar--corner');
      expect(bar.querySelector('[data-testid="margin-resolved-toggle"]')!.textContent).toBe('Show resolved (1)');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    }
  });

  it('Escape in a card lets it go', () => {
    const column = mount();
    const a = thought('A.');
    setAnchors([{ t: a, top: 50 }]);
    act(() => setActiveThought(a.id));
    const slot = column.querySelector<HTMLElement>(`[data-margin-thought="${a.id}"]`)!;
    expect(slot.getAttribute('aria-label')).toBe('Margin note on “A.”');
    act(() => {
      slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(noteSession.get().activeThoughtId).toBeNull();
  });
});
