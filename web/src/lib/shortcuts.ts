// OWNER: S19 app-shell. Global keyboard shortcuts. One owner for each chord, so no feature
// toggles twice: the shell handles Mod-K, Mod-J, Mod-\, Mod-, and Mod-Enter (with a selection)
// in the capture phase and stops them there. Escape closes the top overlay only when nothing
// closer to the focus already handled it.

export type ShortcutAction = 'quickFind' | 'chat' | 'sidebar' | 'settings' | 'askSelection' | 'escape';

interface KeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = nav.userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad|ipod/i.test(p);
}

/** "⌘" on Apple platforms, "Ctrl" elsewhere: for hints and tooltips. */
export function modLabel(mac = isMacPlatform()): string {
  return mac ? '⌘' : 'Ctrl';
}

/** Human label for a chord, e.g. shortcutLabel('J') -> "⌘J" or "Ctrl+J". */
export function shortcutLabel(key: string, mac = isMacPlatform()): string {
  return mac ? `⌘${key}` : `Ctrl+${key}`;
}

/** Which shell action a key event means, or null. Pure, so it can be tested without a DOM. */
export function matchShortcut(e: KeyLike, mac = isMacPlatform()): ShortcutAction | null {
  if (e.isComposing) return null;
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return 'escape';
  // On a Mac, Ctrl stays free for the system (and the editor); elsewhere Ctrl is the modifier.
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === 'Enter') return e.shiftKey ? null : 'askSelection';
  if (e.shiftKey) return null;
  if (key === 'k' || e.code === 'KeyK') return 'quickFind';
  if (key === 'j' || e.code === 'KeyJ') return 'chat';
  if (key === '\\' || e.code === 'Backslash' || e.code === 'IntlBackslash') return 'sidebar';
  if (key === ',' || e.code === 'Comma') return 'settings';
  return null;
}
