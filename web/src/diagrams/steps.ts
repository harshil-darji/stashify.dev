// OWNER: S13 diagrams. Step playback state for DiagramView, kept pure so it is easy to test.
// A diagram's steps are its <… data-step="n" data-caption="…"> groups, ordered by n.
//   play: autoplay is running; groups up to `index` show, earlier ones dimmed.
//   step: the reader is stepping by hand; same look, no timer.
//   all:  everything shows at full strength (the resting view).

export const AUTOPLAY_MS = 900;

export interface DiagramStep {
  step: number;
  caption: string;
}

export interface DiagramInfo {
  title: string;
  steps: DiagramStep[];
}

export interface PlayState {
  index: number;
  mode: 'play' | 'step' | 'all';
}

export type GroupState = 'hidden' | 'past' | 'current' | 'on';

/** Reads the title and ordered steps from sanitised SVG markup (inert parse, nothing runs). */
export function readDiagram(cleanSvg: string): DiagramInfo {
  if (typeof document === 'undefined') return { title: '', steps: [] };
  const t = document.createElement('template');
  t.innerHTML = cleanSvg;
  const svg = t.content.querySelector('svg');
  const title = (svg?.querySelector(':scope > title')?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const byStep = new Map<number, string>();
  for (const g of Array.from(t.content.querySelectorAll('[data-step]'))) {
    const n = Number(g.getAttribute('data-step'));
    if (!Number.isInteger(n) || n < 1) continue;
    const caption = (g.getAttribute('data-caption') ?? '').trim();
    if (!byStep.has(n) || (!byStep.get(n) && caption)) byStep.set(n, caption);
  }
  const steps = [...byStep.entries()].sort((a, b) => a[0] - b[0]).map(([step, caption]) => ({ step, caption }));
  return { title, steps };
}

export function startState(count: number, autoplay: boolean): PlayState {
  if (count < 2 || !autoplay) return { index: Math.max(0, count - 1), mode: 'all' };
  return { index: 0, mode: 'play' };
}

/** One autoplay beat: the next step, then the resting view after the last one. */
export function tick(s: PlayState, count: number): PlayState {
  if (s.mode !== 'play') return s;
  if (s.index < count - 1) return { index: s.index + 1, mode: 'play' };
  return { index: count - 1, mode: 'all' };
}

export function nextState(s: PlayState, count: number): PlayState {
  if (count < 2 || s.mode === 'all') return s;
  if (s.index >= count - 1) return { index: count - 1, mode: 'all' };
  return { index: s.index + 1, mode: 'step' };
}

export function prevState(s: PlayState, count: number): PlayState {
  if (count < 2) return s;
  if (s.mode === 'all') return { index: Math.max(0, count - 2), mode: 'step' };
  return { index: Math.max(0, s.index - 1), mode: 'step' };
}

/** How each step number should look in the given state. */
export function stepStates(info: DiagramInfo, s: PlayState): Map<number, GroupState> {
  const out = new Map<number, GroupState>();
  info.steps.forEach((st, i) => {
    let g: GroupState;
    if (s.mode === 'all' || info.steps.length < 2) g = 'on';
    else if (i < s.index) g = 'past';
    else if (i === s.index) g = 'current';
    else g = 'hidden';
    out.set(st.step, g);
  });
  return out;
}
