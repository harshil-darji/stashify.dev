// OWNER: S19 app-shell. Shell-level actions shared by shortcuts, buttons and features:
// open/close quick find, chat, sidebar and settings, close the top overlay, and the global
// keyboard listener. Features may call these instead of patching the stores directly.
import { navigate } from '../lib/router';
import { matchShortcut, isMacPlatform } from '../lib/shortcuts';
import { PAGES } from '../../../shared/api';
import { noteSession } from './noteSession';
import { sessionStore } from './session';
import { askAboutSelection } from '../ai/actions';

export function setChatOpen(open: boolean): void {
  noteSession.patch({ chatOpen: open });
}
export function toggleChat(): void {
  if (!noteSession.get().noteId) return; // chat is note-scoped
  setChatOpen(!noteSession.get().chatOpen);
}

export function setQuickFindOpen(open: boolean): void {
  sessionStore.patch({ quickFindOpen: open });
}
export function toggleQuickFind(): void {
  setQuickFindOpen(!sessionStore.get().quickFindOpen);
}

export function setSidebarOpen(open: boolean): void {
  sessionStore.patch({ sidebarOpen: open });
}
export function toggleSidebar(): void {
  setSidebarOpen(!sessionStore.get().sidebarOpen);
}

function currentPath(): string {
  return window.location.pathname;
}
function isSettingsPath(): boolean {
  return /^\/settings(\/|$)/.test(currentPath());
}

/** Open settings over the current note (the note stays behind the dialog). */
export function openSettings(section?: string): void {
  if (isSettingsPath()) return;
  const from = noteSession.get().noteId;
  navigate(PAGES.settings(section) + (from ? `?from=${encodeURIComponent(from)}` : ''));
}

/** Leave settings: back to the note it was opened from, else home. */
export function closeSettings(): void {
  if (!isSettingsPath()) return;
  const from = new URLSearchParams(window.location.search).get('from');
  navigate(from ? PAGES.note(from) : PAGES.home, { replace: true });
}

/** Close the overlay closest to the writer. Returns false when nothing was open. */
export function closeTopOverlay(opts: { narrow?: boolean } = {}): boolean {
  const s = sessionStore.get();
  if (s.quickFindOpen) {
    setQuickFindOpen(false);
    return true;
  }
  if (isSettingsPath()) {
    closeSettings();
    return true;
  }
  if (noteSession.get().chatOpen) {
    setChatOpen(false);
    return true;
  }
  const narrow = opts.narrow ?? (typeof window !== 'undefined' && window.innerWidth < 1400);
  if (s.sidebarOpen && narrow) {
    setSidebarOpen(false);
    return true;
  }
  return false;
}

/** Everything Escape might close; if it changed between capture and bubble, someone handled it. */
function overlaySignature(): string {
  const s = sessionStore.get();
  const n = noteSession.get();
  const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]').length;
  return [s.quickFindOpen, s.sidebarOpen, n.chatOpen, n.activeThoughtId, dialogs, window.location.href].join('|');
}

/**
 * Mod-Enter with a selection, pressed while focus is NOT in the editor (the selection toolbar,
 * or the page body after a click outside). Inside the editor its own keymap handles the key.
 */
function selectionAskTarget(target: EventTarget | null): boolean {
  const editor = noteSession.get().editor;
  if (!editor || editor.isDestroyed || editor.state.selection.empty) return false;
  if (sessionStore.get().ai?.enabled === false) return false;
  const el = target instanceof Node ? target : null;
  if (!el || el === document.body || el === document.documentElement) return true;
  if (editor.view.dom.contains(el)) return false;
  return el instanceof Element && !!el.closest('[data-testid="selection-toolbar"]');
}

// A Mod-K pressed while the session is still loading (the boot screen, right after a page
// load) has no shell listener to land on yet. Hold it, so quick find opens once the writer is
// signed in instead of the key being lost (or reaching the browser's own Ctrl-K).
let heldQuickFind = false;
let releaseHold: (() => void) | null = null;

/**
 * While the session loads: catch Mod-K and remember it. Idempotent (main.tsx starts it before
 * React mounts, App keeps it while status is 'loading'). Returns the uninstaller.
 */
export function holdEarlyShortcuts(): () => void {
  if (releaseHold) return releaseHold;
  const mac = isMacPlatform();
  const onKey = (e: KeyboardEvent) => {
    if (matchShortcut(e, mac) !== 'quickFind') return;
    e.preventDefault();
    heldQuickFind = true;
  };
  window.addEventListener('keydown', onKey, true);
  const release = () => {
    window.removeEventListener('keydown', onKey, true);
    if (releaseHold === release) releaseHold = null;
  };
  releaseHold = release;
  return release;
}

/** Forget a held Mod-K (e.g. the session turned out to be signed out). */
export function dropEarlyShortcuts(): void {
  heldQuickFind = false;
}

/** Install the window listeners. Returns an uninstaller. Opens quick find if Mod-K was held. */
export function installGlobalShortcuts(): () => void {
  const mac = isMacPlatform();
  let escSig: string | null = null;
  if (heldQuickFind) {
    heldQuickFind = false;
    setQuickFindOpen(true);
  }

  const onCapture = (e: KeyboardEvent) => {
    const action = matchShortcut(e, mac);
    if (!action) return;
    if (action === 'escape') {
      escSig = overlaySignature();
      return;
    }
    if (action === 'askSelection') {
      if (!selectionAskTarget(e.target)) return; // inputs and the editor keep their own Mod-Enter
      const editor = noteSession.get().editor!;
      e.preventDefault();
      e.stopPropagation();
      void askAboutSelection(editor);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (action === 'quickFind') toggleQuickFind();
    else if (action === 'chat') toggleChat();
    else if (action === 'sidebar') toggleSidebar();
    else if (action === 'settings') openSettings();
  };

  const onBubble = (e: KeyboardEvent) => {
    if (matchShortcut(e, mac) !== 'escape') return;
    const before = escSig;
    escSig = null;
    if (e.defaultPrevented) return;
    if (before !== null && before !== overlaySignature()) return;
    if (closeTopOverlay()) e.preventDefault();
  };

  window.addEventListener('keydown', onCapture, true);
  window.addEventListener('keydown', onBubble);
  return () => {
    window.removeEventListener('keydown', onCapture, true);
    window.removeEventListener('keydown', onBubble);
  };
}
