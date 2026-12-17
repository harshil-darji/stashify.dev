// OWNER: S14 settings-memory. Frozen export used by S19: apply Prefs to <html> (data-theme,
// --text-size, --column, --ai-ink from inkColor, AI lettering serif/sans).
// Also keeps a copy in localStorage so the shell can paint the right theme before the
// settings request returns (applyCachedPrefs).
import type { Prefs, TextSize } from '../../../shared/types';
import { DEFAULT_PREFS, INK_COLORS } from '../../../shared/types';
import { STORAGE_PREFIX } from '../../../shared/brand';
import './applyPrefs.css';

export const TEXT_SIZE_PX: Record<TextSize, number> = { small: 15.5, regular: 17, large: 19 };
const CACHE_KEY = `${STORAGE_PREFIX}:prefs`;

let last: Prefs | null = null;
let media: MediaQueryList | null = null;

function systemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (!media) {
    media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (last && last.theme === 'system') applyPrefs(last); };
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
    else if (typeof (media as MediaQueryList).addListener === 'function') (media as MediaQueryList).addListener(onChange);
  }
  return media.matches;
}

/** The theme that is actually showing ('system' resolved). */
export function resolvedTheme(prefs: Pick<Prefs, 'theme'>): 'light' | 'dark' {
  if (prefs.theme === 'system') return systemDark() ? 'dark' : 'light';
  return prefs.theme;
}

export function applyPrefs(prefs: Prefs): void {
  if (typeof document === 'undefined') return;
  last = prefs;
  const root = document.documentElement;
  const theme = resolvedTheme(prefs);
  root.dataset.theme = theme;
  root.dataset.themePref = prefs.theme;
  root.dataset.aiLettering = prefs.aiLettering;
  root.dataset.textSize = prefs.textSize;
  root.dataset.placement = prefs.placement;
  root.style.colorScheme = theme;
  root.style.setProperty('--text-size', `${TEXT_SIZE_PX[prefs.textSize] ?? TEXT_SIZE_PX.regular}px`);
  const width = Number.isFinite(prefs.pageWidth) ? Math.min(880, Math.max(560, Math.round(prefs.pageWidth))) : DEFAULT_PREFS.pageWidth;
  root.style.setProperty('--column', `${width}px`);
  const ink = (INK_COLORS as readonly string[]).includes(prefs.inkColor) ? prefs.inkColor : DEFAULT_PREFS.inkColor;
  root.style.setProperty('--ai-ink', `var(--ink-${ink})`);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(prefs)); } catch { /* private mode: fine */ }
}

/** Apply the last prefs this device saw (call once at boot, before settings load). */
export function applyCachedPrefs(): Prefs | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const p = { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Prefs>) };
    applyPrefs(p);
    return p;
  } catch {
    return null;
  }
}
