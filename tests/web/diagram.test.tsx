// @vitest-environment jsdom
// OWNER: S13 diagrams. DiagramView playback, captions, larger view and accessibility.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DiagramView } from '../../web/src/diagrams/DiagramView';
import { AUTOPLAY_MS, nextState, prevState, readDiagram, startState, stepStates, tick } from '../../web/src/diagrams/steps';
import { DIAGRAM_EXAMPLE_SVG } from '../../shared/diagram';

const CAPTIONS = [
  'Start with the claim you are making.',
  'Under it sits whatever holds it up.',
  'Then ask the question that could knock it over.',
];

const caption = () => screen.getByTestId('diagram-caption').textContent;
const groupStates = (root: HTMLElement = screen.getByTestId('diagram')) =>
  Array.from(root.querySelectorAll('.dgm-svg [data-step]')).map((g) => g.getAttribute('data-dg'));

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  setReducedMotion(false);
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as unknown as typeof requestAnimationFrame;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('steps (pure)', () => {
  it('reads title and ordered steps from markup', () => {
    const info = readDiagram(
      '<svg><title>T</title><g data-step="3" data-caption="c"/><g data-step="1" data-caption="a"/><g data-step="2"/><g data-step="2" data-caption="b"/></svg>',
    );
    expect(info).toEqual({
      title: 'T',
      steps: [
        { step: 1, caption: 'a' },
        { step: 2, caption: 'b' },
        { step: 3, caption: 'c' },
      ],
    });
  });

  it('autoplay walks every step then rests with everything shown', () => {
    let s = startState(3, true);
    const seen = [s];
    while (s.mode === 'play') seen.push((s = tick(s, 3)));
    expect(seen).toEqual([
      { index: 0, mode: 'play' },
      { index: 1, mode: 'play' },
      { index: 2, mode: 'play' },
      { index: 2, mode: 'all' },
    ]);
    expect(startState(3, false)).toEqual({ index: 2, mode: 'all' });
    expect(startState(1, true)).toEqual({ index: 0, mode: 'all' });
  });

  it('back and forward move by hand and never run off the ends', () => {
    expect(prevState({ index: 2, mode: 'all' }, 3)).toEqual({ index: 1, mode: 'step' });
    expect(prevState({ index: 0, mode: 'step' }, 3)).toEqual({ index: 0, mode: 'step' });
    expect(nextState({ index: 1, mode: 'play' }, 3)).toEqual({ index: 2, mode: 'step' });
    expect(nextState({ index: 2, mode: 'step' }, 3)).toEqual({ index: 2, mode: 'all' });
    expect(nextState({ index: 2, mode: 'all' }, 3)).toEqual({ index: 2, mode: 'all' });
  });

  it('dims earlier steps while stepping and hides later ones', () => {
    const info = readDiagram(DIAGRAM_EXAMPLE_SVG);
    expect([...stepStates(info, { index: 1, mode: 'step' }).values()]).toEqual(['past', 'current', 'hidden']);
    expect([...stepStates(info, { index: 2, mode: 'all' }).values()]).toEqual(['on', 'on', 'on']);
  });
});

describe('DiagramView', () => {
  it('autoplays at 900ms a step, captions follow, then everything shows', () => {
    vi.useFakeTimers();
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} caption="A sketch" />);
    expect(screen.getByTestId('diagram').getAttribute('data-mode')).toBe('play');
    expect(caption()).toBe(CAPTIONS[0]);
    expect(groupStates()).toEqual(['current', 'hidden', 'hidden']);

    act(() => vi.advanceTimersByTime(AUTOPLAY_MS));
    expect(caption()).toBe(CAPTIONS[1]);
    expect(groupStates()).toEqual(['past', 'current', 'hidden']);

    act(() => vi.advanceTimersByTime(AUTOPLAY_MS));
    expect(caption()).toBe(CAPTIONS[2]);
    expect(groupStates()).toEqual(['past', 'past', 'current']);

    act(() => vi.advanceTimersByTime(AUTOPLAY_MS));
    expect(screen.getByTestId('diagram').getAttribute('data-mode')).toBe('all');
    expect(caption()).toBe('A sketch');
    expect(groupStates()).toEqual(['on', 'on', 'on']);
  });

  it('steps back, forward and replays through the captions', () => {
    vi.useFakeTimers();
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} caption="A sketch" autoplay={false} />);
    const prev = screen.getByTestId('diagram-prev');
    const next = screen.getByTestId('diagram-next');
    const replay = screen.getByTestId('diagram-replay');

    // Resting view: everything at full strength, the overall caption.
    expect(caption()).toBe('A sketch');
    expect(next).toHaveProperty('disabled', true);

    fireEvent.click(prev);
    expect(caption()).toBe(CAPTIONS[1]);
    expect(groupStates()).toEqual(['past', 'current', 'hidden']);
    fireEvent.click(prev);
    expect(caption()).toBe(CAPTIONS[0]);
    expect(prev).toHaveProperty('disabled', true);
    expect(groupStates()).toEqual(['current', 'hidden', 'hidden']);

    fireEvent.click(next);
    expect(caption()).toBe(CAPTIONS[1]);
    fireEvent.click(next);
    expect(caption()).toBe(CAPTIONS[2]);
    expect(screen.getByText('3/3')).toBeTruthy();
    fireEvent.click(next);
    expect(caption()).toBe('A sketch');
    expect(groupStates()).toEqual(['on', 'on', 'on']);

    // Stepping by hand never starts a timer.
    act(() => vi.advanceTimersByTime(AUTOPLAY_MS * 5));
    expect(caption()).toBe('A sketch');

    fireEvent.click(replay);
    expect(caption()).toBe(CAPTIONS[0]);
    act(() => vi.advanceTimersByTime(AUTOPLAY_MS));
    expect(caption()).toBe(CAPTIONS[1]);
  });

  it('arrow keys step when focus is on the controls', () => {
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} autoplay={false} />);
    const prev = screen.getByTestId('diagram-prev');
    prev.focus();
    fireEvent.keyDown(prev, { key: 'ArrowLeft' });
    expect(caption()).toBe(CAPTIONS[1]);
    fireEvent.keyDown(prev, { key: 'ArrowRight' });
    expect(caption()).toBe(CAPTIONS[2]);
  });

  it('respects reduced motion: no autoplay, replay goes to step one without a timer', () => {
    vi.useFakeTimers();
    setReducedMotion(true);
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} caption="A sketch" />);
    expect(screen.getByTestId('diagram').getAttribute('data-mode')).toBe('all');
    expect(groupStates()).toEqual(['on', 'on', 'on']);
    fireEvent.click(screen.getByTestId('diagram-replay'));
    expect(caption()).toBe(CAPTIONS[0]);
    act(() => vi.advanceTimersByTime(AUTOPLAY_MS * 3));
    expect(caption()).toBe(CAPTIONS[0]);
  });

  it('is accessible: role img with the title, caption and every step', () => {
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} caption="A sketch" autoplay={false} />);
    const img = screen.getByRole('img');
    const label = img.getAttribute('aria-label')!;
    expect(label).toContain('A claim, what holds it up, and the question that tests it');
    expect(label).toContain('A sketch');
    for (const c of CAPTIONS) expect(label).toContain(c);
    expect(img.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('diagram-caption').getAttribute('aria-live')).toBe('polite');
    for (const id of ['diagram-prev', 'diagram-next', 'diagram-replay', 'diagram-larger']) {
      const b = screen.getByTestId(id);
      expect(b.tagName).toBe('BUTTON');
      expect(b.getAttribute('aria-label')).toBeTruthy();
    }
  });

  it('never lets hostile markup through', () => {
    const evil =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwned=1"><script>window.__pwned=1</script>' +
      '<g data-step="1" data-caption="one"><rect width="5" height="5"/></g><g data-step="2" data-caption="two">' +
      '<a href="javascript:alert(1)"><text>x</text></a><foreignObject><img src="x" onerror="window.__pwned=1"></foreignObject></g></svg>';
    const { container } = render(<DiagramView svg={evil} autoplay={false} />);
    expect(container.querySelector('script, foreignObject, img, a, [onload], [onerror]')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(caption()).toBe('');
    fireEvent.click(screen.getByTestId('diagram-prev'));
    expect(caption()).toBe('one');
  });

  it('shows a calm fallback for unusable input', () => {
    render(<DiagramView svg="<div>not a drawing</div>" />);
    expect(screen.getByTestId('diagram').textContent).toMatch(/couldn.t be shown/);
    expect(screen.queryByTestId('diagram-next')).toBeNull();
  });

  it('a single-step drawing has no step controls but can still be enlarged', () => {
    render(
      <DiagramView svg={'<svg viewBox="0 0 10 10"><g data-step="1" data-caption="Only"><rect/></g></svg>'} caption="Solo" />,
    );
    expect(screen.queryByTestId('diagram-prev')).toBeNull();
    expect(screen.queryByTestId('diagram-replay')).toBeNull();
    expect(screen.getByTestId('diagram-larger')).toBeTruthy();
    expect(caption()).toBe('Solo');
  });

  it('two diagrams on one page never share ids', () => {
    render(
      <>
        <DiagramView svg={DIAGRAM_EXAMPLE_SVG} autoplay={false} />
        <DiagramView svg={DIAGRAM_EXAMPLE_SVG} autoplay={false} />
      </>,
    );
    const ids = Array.from(document.querySelectorAll('[data-testid="diagram"] [id]')).map((e) => e.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    // Each marker reference points at its own diagram's marker.
    for (const fig of screen.getAllByTestId('diagram')) {
      const id = fig.querySelector('marker')!.id;
      for (const p of Array.from(fig.querySelectorAll('[marker-end]'))) expect(p.getAttribute('marker-end')).toBe(`url(#${id})`);
    }
  });

  it('"See it larger" opens a full view that shares the step and closes on Escape', async () => {
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} caption="A sketch" autoplay={false} />);
    fireEvent.click(screen.getByTestId('diagram-prev'));
    const larger = screen.getByTestId('diagram-larger');
    fireEvent.click(larger);

    const full = screen.getByTestId('diagram-full');
    expect(full.getAttribute('role')).toBe('dialog');
    expect(full.getAttribute('aria-modal')).toBe('true');
    const close = within(full).getByRole('button', { name: 'Close larger view' });
    expect(document.activeElement).toBe(close);
    // Same step as the inline view, its own ids.
    expect(within(full).getByText(CAPTIONS[1])).toBeTruthy();
    expect(groupStates(full)).toEqual(['past', 'current', 'hidden']);
    const inlineMarker = screen.getByTestId('diagram').querySelector('marker')!.id;
    expect(full.querySelector('marker')!.id).not.toBe(inlineMarker);
    // Stepping in the full view moves the inline view too.
    fireEvent.click(within(full).getByRole('button', { name: 'Next step' }));
    expect(caption()).toBe(CAPTIONS[2]);
    // Test ids stay unique on the page while it is open.
    expect(screen.getAllByTestId('diagram-next')).toHaveLength(1);

    fireEvent.keyDown(full, { key: 'Escape' });
    expect(screen.queryByTestId('diagram-full')).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(document.activeElement).toBe(larger);
  });

  it('the full view closes on its backdrop and traps Tab', () => {
    render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} autoplay={false} />);
    fireEvent.click(screen.getByTestId('diagram-larger'));
    const full = screen.getByTestId('diagram-full');
    const buttons = Array.from(full.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    buttons[buttons.length - 1].focus();
    fireEvent.keyDown(full, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(full, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.mouseDown(full);
    expect(screen.queryByTestId('diagram-full')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('restarts playback when the drawing changes', () => {
    vi.useFakeTimers();
    const { rerender } = render(<DiagramView svg={DIAGRAM_EXAMPLE_SVG} autoplay={false} />);
    fireEvent.click(screen.getByTestId('diagram-prev'));
    expect(caption()).toBe(CAPTIONS[1]);
    const redrawn = DIAGRAM_EXAMPLE_SVG.replace('Start with the claim you are making.', 'A new first step.');
    rerender(<DiagramView svg={redrawn} autoplay={false} caption="Redrawn" />);
    expect(caption()).toBe('Redrawn');
  });
});
