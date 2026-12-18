// Resizable panes: the sidebar, the side chat and the margin cards each keep a width the
// person dragged to. Widths are per device (localStorage) and applied as CSS custom properties,
// so the layout CSS keeps working from tokens: --sidebar-w, --chat-w and --card-w.
import { createStore } from '../lib/store';
import { STORAGE_PREFIX } from '../../../shared/brand';

export type Pane = 'sidebar' | 'chat' | 'margin';

export interface PaneSpec {
  min: number;
  max: number;
  def: number;
  cssVar: string;
  label: string;
}

export const PANES: Record<Pane, PaneSpec> = {
  sidebar: { min: 220, max: 440, def: 264, cssVar: '--sidebar-w', label: 'Resize the sidebar' },
  chat: { min: 320, max: 760, def: 400, cssVar: '--chat-w', label: 'Resize the side chat' },
  margin: { min: 200, max: 440, def: 264, cssVar: '--card-w', label: 'Resize the margin notes' },
};

/** Room the writing column always keeps, so a pane can never squeeze the text away. */
export const KEEP_FOR_TEXT = 360;

const key = (p: Pane) => `${STORAGE_PREFIX}:pane:${p}`;

export function clampPane(p: Pane, w: number, viewport = typeof window === 'undefined' ? 4096 : window.innerWidth): number {
  const spec = PANES[p];
  const roomy = Math.max(spec.min, viewport - KEEP_FOR_TEXT);
  return Math.round(Math.min(spec.max, roomy, Math.max(spec.min, w)));
}

function readOne(p: Pane): number {
  try {
    const v = Number(localStorage.getItem(key(p)));
    return Number.isFinite(v) && v > 0 ? Math.round(Math.min(PANES[p].max, Math.max(PANES[p].min, v))) : PANES[p].def;
  } catch {
    return PANES[p].def;
  }
}

export function readPaneWidths(): Record<Pane, number> {
  return { sidebar: readOne('sidebar'), chat: readOne('chat'), margin: readOne('margin') };
}

/** Current widths. The margin layout reads `margin` to size its cards. */
export const paneStore = createStore<Record<Pane, number>>(readPaneWidths());

function applyCss(p: Pane, w: number): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.style;
  if (w === PANES[p].def) root.removeProperty(PANES[p].cssVar);
  else root.setProperty(PANES[p].cssVar, `${w}px`);
}

/** Set a pane's width; `persist` false while a drag is still moving. */
export function setPaneWidth(p: Pane, w: number, persist = true): number {
  const width = Math.round(Math.min(PANES[p].max, Math.max(PANES[p].min, w)));
  applyCss(p, width);
  if (paneStore.get()[p] !== width) paneStore.patch({ [p]: width } as Partial<Record<Pane, number>>);
  if (persist) {
    try {
      if (width === PANES[p].def) localStorage.removeItem(key(p));
      else localStorage.setItem(key(p), String(width));
    } catch {
      /* private mode: keep it for this page only */
    }
  }
  return width;
}

/** Apply the saved widths at start-up, and follow other tabs. */
export function installPaneWidths(): () => void {
  const now = readPaneWidths();
  (Object.keys(now) as Pane[]).forEach((p) => setPaneWidth(p, now[p], false));
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    const p = (Object.keys(PANES) as Pane[]).find((x) => e.key === key(x));
    if (p) setPaneWidth(p, readOne(p), false);
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
