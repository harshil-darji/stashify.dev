// @vitest-environment jsdom
// OWNER: S19 app-shell. Shell behaviour: shortcuts, Escape layering, the AI notice, the
// first-run name prompt, "/" routing, NotePage composition and its local-first fallbacks.
// Feature components from other slices are replaced by small fakes so this tests the wiring.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NoteMeta, Thought, AiStatus } from '../../shared/types';
import { DEFAULT_PREFS } from '../../shared/types';

// ---------- fakes for other slices ----------
const { docs, readAlongCalls, asked, apiFake } = vi.hoisted(() => ({
  docs: [] as { noteId: string; flush: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }[],
  readAlongCalls: [] as unknown[][],
  asked: [] as unknown[],
  apiFake: {
    note: vi.fn(),
    thoughts: vi.fn(),
    aiStatus: vi.fn(),
    settings: vi.fn(),
    patchSettings: vi.fn(),
    notes: vi.fn(),
    welcome: vi.fn(),
    createNote: vi.fn(),
    me: vi.fn(),
  },
}));
vi.mock('../../web/src/sync/noteDoc', () => ({
  openNoteDoc: (noteId: string) => {
    const d = {
      noteId,
      ydoc: { fake: noteId },
      whenLocalReady: Promise.resolve(),
      flush: vi.fn(async () => true),
      destroy: vi.fn(),
    };
    docs.push(d);
    return d;
  },
}));
vi.mock('../../web/src/sync/SaveStatus', () => ({ SaveStatus: () => <span data-testid="save-status">Saved</span> }));
vi.mock('../../web/src/editor/Editor', () => ({
  NoteEditor: (p: { noteId: string; ydoc: { fake: string } }) => (
    <div data-testid="editor" data-note={p.noteId} data-doc={p.ydoc.fake} />
  ),
}));
vi.mock('../../web/src/editor/TitleInput', () => ({ TitleInput: () => <input data-testid="note-title" aria-label="Title" /> }));
vi.mock('../../web/src/anchoring/Margin', () => ({ Margin: () => <aside data-testid="margin" /> }));
vi.mock('../../web/src/header/NoteHeader', () => ({
  NoteHeader: (p: { note: NoteMeta }) => <div data-testid="note-header" data-mode={p.note.readMode} />,
}));
vi.mock('../../web/src/chat/ChatPanel', () => ({
  ChatPanel: (p: { noteId: string; onClose(): void }) => (
    <section data-testid="chat-panel">
      <button type="button" onClick={p.onClose}>close chat</button>
    </section>
  ),
}));
vi.mock('../../web/src/chat/ChatButton', async () => {
  const { useStore } = await import('../../web/src/lib/store');
  const { noteSession } = await import('../../web/src/state/noteSession');
  return {
    ChatButton: () => {
      const open = useStore(noteSession, (s) => s.chatOpen);
      return (
        <button type="button" data-testid="chat-button" aria-pressed={open} onClick={() => noteSession.patch({ chatOpen: !open })}>
          Chat
        </button>
      );
    },
  };
});
vi.mock('../../web/src/voice/VoiceHint', () => ({ VoiceHint: () => <div data-testid="voice-hint" /> }));
vi.mock('../../web/src/voice/useDictation', () => ({ useDictation: () => ({ listening: false, supported: false }) }));
vi.mock('../../web/src/readalong/useReadAlong', () => ({
  useReadAlong: (editor: unknown, meta: unknown) => {
    readAlongCalls.push([editor, meta]);
  },
}));
vi.mock('../../web/src/ai/actions', () => ({
  askAboutSelection: async (editor: unknown) => {
    asked.push(editor);
  },
}));
vi.mock('../../web/src/settings/applyPrefs', () => ({ applyPrefs: vi.fn() }));

// ---------- api fake ----------
vi.mock('../../web/src/lib/api', async (orig) => {
  const real = await orig<typeof import('../../web/src/lib/api')>();
  return { ...real, api: apiFake };
});

import { ApiError } from '../../web/src/lib/api';
import { matchShortcut } from '../../web/src/lib/shortcuts';
import { noteSession, initialNoteSession } from '../../web/src/state/noteSession';
import { sessionStore } from '../../web/src/state/session';
import { closeTopOverlay, dropEarlyShortcuts, holdEarlyShortcuts, installGlobalShortcuts } from '../../web/src/state/shell';
import { AiNotice, aiNoticeText } from '../../web/src/pages/AiNotice';
import { NamePrompt } from '../../web/src/onboarding/NamePrompt';
import { pickHomeNote } from '../../web/src/pages/HomeRedirect';
import { NotePage } from '../../web/src/pages/NotePage';
import { bootSession, watchSignIn } from '../../web/src/state/boot';
import { AI_CALL_NAME } from '../../shared/brand';

const meta = (id: string, over: Partial<NoteMeta> = {}): NoteMeta => ({
  id, folderId: null, title: 'A note', readMode: 'auto', goal: '', personaId: null, webEnabled: false,
  voiceEnabled: false, cowriter: false, isWelcome: false, revision: 1, createdAt: 1, updatedAt: 1, ...over,
});
const thought = (id: string, noteId: string): Thought => ({
  id, noteId, kind: 'question', status: 'open', pinned: false, origin: 'read', quote: 'q', blockId: null,
  occurrence: 0, personaId: null, personaVersionId: null, createdAt: 1, updatedAt: 1, messages: [],
});
const aiOk: AiStatus = {
  enabled: true, provider: 'mock', model: null, vision: false, webSearch: false, tts: false, message: null,
  usage: { used: 0, limit: null, remaining: null, periodStart: 0 },
};

const key = (k: string, o: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o });

beforeEach(() => {
  localStorage.clear();
  docs.length = 0;
  readAlongCalls.length = 0;
  asked.length = 0;
  Object.values(apiFake).forEach((f) => f.mockReset());
  apiFake.aiStatus.mockResolvedValue(aiOk);
  apiFake.patchSettings.mockResolvedValue({});
  noteSession.set({ ...initialNoteSession });
  sessionStore.patch({
    status: 'signedIn', prefs: DEFAULT_PREFS, onboarded: true, ai: aiOk, displayName: null,
    sidebarOpen: false, quickFindOpen: false, user: null,
  });
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
});

// ===================================================================================
describe('matchShortcut', () => {
  const base = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  it('maps Ctrl chords off a Mac', () => {
    expect(matchShortcut({ ...base, key: 'k', ctrlKey: true }, false)).toBe('quickFind');
    expect(matchShortcut({ ...base, key: 'J', ctrlKey: true }, false)).toBe('chat');
    expect(matchShortcut({ ...base, key: '\\', ctrlKey: true }, false)).toBe('sidebar');
    expect(matchShortcut({ ...base, key: ',', ctrlKey: true }, false)).toBe('settings');
    expect(matchShortcut({ ...base, key: 'Enter', ctrlKey: true }, false)).toBe('askSelection');
    expect(matchShortcut({ ...base, key: 'Escape' }, false)).toBe('escape');
  });
  it('maps Cmd chords on a Mac and leaves Ctrl alone there', () => {
    expect(matchShortcut({ ...base, key: 'k', metaKey: true }, true)).toBe('quickFind');
    expect(matchShortcut({ ...base, key: 'k', ctrlKey: true }, true)).toBeNull();
  });
  it('uses the physical key when a layout types something else', () => {
    expect(matchShortcut({ ...base, key: 'л', code: 'KeyK', ctrlKey: true }, false)).toBe('quickFind');
    expect(matchShortcut({ ...base, key: '#', code: 'Backslash', ctrlKey: true }, false)).toBe('sidebar');
  });
  it('ignores plain typing, Alt and Shift chords, and IME composition', () => {
    expect(matchShortcut({ ...base, key: 'k' }, false)).toBeNull();
    expect(matchShortcut({ ...base, key: 'k', ctrlKey: true, altKey: true }, false)).toBeNull();
    expect(matchShortcut({ ...base, key: 'k', ctrlKey: true, shiftKey: true }, false)).toBeNull();
    expect(matchShortcut({ ...base, key: 'Escape', isComposing: true }, false)).toBeNull();
  });
});

// ===================================================================================
describe('global shortcuts', () => {
  let uninstall: () => void;
  beforeEach(() => {
    uninstall = installGlobalShortcuts();
  });
  afterEach(() => uninstall());

  it('Mod-K toggles quick find exactly once, even if a feature also listens', () => {
    const other = vi.fn();
    window.addEventListener('keydown', other);
    const ev = key('k', { ctrlKey: true });
    window.dispatchEvent(ev);
    expect(sessionStore.get().quickFindOpen).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
    expect(other).not.toHaveBeenCalled();
    window.dispatchEvent(key('k', { ctrlKey: true }));
    expect(sessionStore.get().quickFindOpen).toBe(false);
    window.removeEventListener('keydown', other);
  });

  it('Mod-J toggles the chat only while a note is open', () => {
    window.dispatchEvent(key('j', { ctrlKey: true }));
    expect(noteSession.get().chatOpen).toBe(false);
    noteSession.patch({ noteId: 'n1' });
    document.body.dispatchEvent(key('j', { ctrlKey: true }));
    expect(noteSession.get().chatOpen).toBe(true);
    document.body.dispatchEvent(key('j', { ctrlKey: true }));
    expect(noteSession.get().chatOpen).toBe(false);
  });

  it('Mod-\\ toggles the sidebar and Mod-, opens settings over the open note', () => {
    window.dispatchEvent(key('\\', { ctrlKey: true }));
    expect(sessionStore.get().sidebarOpen).toBe(true);
    noteSession.patch({ noteId: 'n9' });
    window.dispatchEvent(key(',', { ctrlKey: true }));
    expect(window.location.pathname).toBe('/settings');
    expect(new URLSearchParams(window.location.search).get('from')).toBe('n9');
  });

  it('Escape closes the top overlay first: quick find, then settings, then chat', () => {
    noteSession.patch({ noteId: 'n1', chatOpen: true });
    sessionStore.patch({ quickFindOpen: true });
    window.history.replaceState(null, '', '/settings/customize?from=n1');
    document.body.dispatchEvent(key('Escape'));
    expect(sessionStore.get().quickFindOpen).toBe(false);
    expect(window.location.pathname).toBe('/settings/customize');
    document.body.dispatchEvent(key('Escape'));
    expect(window.location.pathname).toBe('/n/n1');
    expect(noteSession.get().chatOpen).toBe(true);
    document.body.dispatchEvent(key('Escape'));
    expect(noteSession.get().chatOpen).toBe(false);
    expect(closeTopOverlay()).toBe(false);
  });

  it('Escape handled closer to the focus (a card collapsing) closes nothing else', () => {
    noteSession.patch({ noteId: 'n1', chatOpen: true, activeThoughtId: 't1' });
    const card = document.createElement('div');
    document.body.appendChild(card);
    card.addEventListener('keydown', () => noteSession.patch({ activeThoughtId: null }));
    card.dispatchEvent(key('Escape'));
    expect(noteSession.get().chatOpen).toBe(true);
    const prevented = document.createElement('div');
    document.body.appendChild(prevented);
    prevented.addEventListener('keydown', (e) => e.preventDefault());
    prevented.dispatchEvent(key('Escape'));
    expect(noteSession.get().chatOpen).toBe(true);
  });

  it('Mod-Enter asks about the selection from the toolbar, but leaves the editor and inputs alone', () => {
    const editorDom = document.createElement('div');
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'selection-toolbar');
    const btn = document.createElement('button');
    toolbar.appendChild(btn);
    const input = document.createElement('input');
    document.body.append(editorDom, toolbar, input);
    const fakeEditor = { isDestroyed: false, state: { selection: { empty: false } }, view: { dom: editorDom } };
    noteSession.patch({ noteId: 'n1', editor: fakeEditor as never });

    editorDom.dispatchEvent(key('Enter', { ctrlKey: true }));
    input.dispatchEvent(key('Enter', { ctrlKey: true }));
    expect(asked).toHaveLength(0);
    const ev = key('Enter', { ctrlKey: true });
    btn.dispatchEvent(ev);
    expect(asked).toEqual([fakeEditor]);
    expect(ev.defaultPrevented).toBe(true);

    sessionStore.patch({ ai: { ...aiOk, enabled: false } });
    btn.dispatchEvent(key('Enter', { ctrlKey: true }));
    expect(asked).toHaveLength(1);
  });
});

// ===================================================================================
describe('Mod-K pressed while the session loads', () => {
  it('is held and opens quick find once the shell installs', () => {
    const release = holdEarlyShortcuts();
    expect(holdEarlyShortcuts()).toBe(release); // main.tsx and App both hold: one listener
    const ev = key('k', { ctrlKey: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(sessionStore.get().quickFindOpen).toBe(false);
    release();
    const uninstall = installGlobalShortcuts();
    expect(sessionStore.get().quickFindOpen).toBe(true);
    uninstall();
    // used up: a later install opens nothing
    sessionStore.patch({ quickFindOpen: false });
    installGlobalShortcuts()();
    expect(sessionStore.get().quickFindOpen).toBe(false);
  });

  it('is dropped when the session turns out signed out', () => {
    const release = holdEarlyShortcuts();
    window.dispatchEvent(key('k', { ctrlKey: true }));
    release();
    dropEarlyShortcuts();
    installGlobalShortcuts()();
    expect(sessionStore.get().quickFindOpen).toBe(false);
  });
});

// ===================================================================================
describe('AiNotice', () => {
  it('says nothing when the AI is fine', () => {
    render(<AiNotice />);
    expect(screen.queryByTestId('ai-notice')).toBeNull();
    expect(aiNoticeText(aiOk, null)).toBeNull();
  });

  it('shows one calm line when the AI is off, and can be hidden', () => {
    sessionStore.patch({ ai: { ...aiOk, enabled: false, provider: 'none', message: null } });
    render(<AiNotice />);
    const n = screen.getByTestId('ai-notice');
    expect(n.getAttribute('role')).toBe('status');
    expect(n.textContent).toContain(AI_CALL_NAME);
    expect(n.textContent).toMatch(/writing still saves/i);
    fireEvent.click(screen.getByRole('button', { name: /hide/i }));
    expect(screen.queryByTestId('ai-notice')).toBeNull();
  });

  it('prefers the note-level message (limit, unreachable) and clears it on hide', () => {
    render(<AiNotice />);
    act(() => noteSession.patch({ aiNotice: 'Margin notes are paused until tomorrow.' }));
    expect(screen.getByTestId('ai-notice').textContent).toContain('paused until tomorrow');
    fireEvent.click(screen.getByRole('button', { name: /hide/i }));
    expect(noteSession.get().aiNotice).toBeNull();
  });

  it('a model failure gets a Details link with what went wrong', () => {
    render(<AiNotice />);
    act(() => noteSession.patch({
      aiNotice: "That one didn't go through. Try again in a moment.",
      aiNoticeDetail: { engine: 'Claude Code', status: 401, code: 'cli_signed_out', message: 'Sign in to Claude Code in a terminal on the server first.', hint: 'Sign in to Claude Code in a terminal on the server, then try again.' },
    }));
    fireEvent.click(screen.getByTestId('ai-notice-details-link'));
    expect(screen.getByTestId('ai-notice-details-status').textContent).toBe('401');
    expect(screen.getByTestId('ai-notice-details-hint').textContent).toContain('Sign in to Claude Code');
    fireEvent.click(screen.getByRole('button', { name: /hide this notice/i }));
    expect(noteSession.get().aiNoticeDetail).toBeNull();
  });

  it('no Details link on a notice without a detail', () => {
    render(<AiNotice />);
    act(() => noteSession.patch({ aiNotice: 'Margin notes are paused until tomorrow.', aiNoticeDetail: null }));
    expect(screen.queryByTestId('ai-notice-details-link')).toBeNull();
  });

  it('treats a spent limit as a notice', () => {
    expect(aiNoticeText({ ...aiOk, usage: { used: 50, limit: 50, remaining: 0, periodStart: 0 } }, null)).toMatch(/used/i);
  });
});

// ===================================================================================
describe('NamePrompt', () => {
  it('Save stores the trimmed name and marks onboarding done without waiting', async () => {
    sessionStore.patch({ onboarded: false, displayName: null });
    const done = vi.fn();
    render(<NamePrompt onDone={done} />);
    fireEvent.change(screen.getByTestId('name-prompt-input'), { target: { value: '  Ada  ' } });
    fireEvent.click(screen.getByTestId('name-prompt-save'));
    expect(done).toHaveBeenCalledOnce();
    expect(apiFake.patchSettings).toHaveBeenCalledWith({ displayName: 'Ada', onboarded: true });
    expect(sessionStore.get()).toMatchObject({ onboarded: true, displayName: 'Ada' });
  });

  it('Skip only marks onboarding done, and a failed request still lets the writer on', async () => {
    apiFake.patchSettings.mockRejectedValue(new Error('offline'));
    sessionStore.patch({ onboarded: false, displayName: 'Prefilled' });
    const done = vi.fn();
    render(<NamePrompt onDone={done} />);
    expect((screen.getByTestId('name-prompt-input') as HTMLInputElement).value).toBe('Prefilled');
    fireEvent.click(screen.getByTestId('name-prompt-skip'));
    expect(apiFake.patchSettings).toHaveBeenCalledWith({ onboarded: true });
    expect(done).toHaveBeenCalledOnce();
    expect(sessionStore.get().onboarded).toBe(true);
  });
});

// ===================================================================================
describe('pickHomeNote', () => {
  it('opens the most recently edited note', async () => {
    apiFake.notes.mockResolvedValue({ notes: [{ id: 'recent' }], nextCursor: null, total: 1 });
    expect(await pickHomeNote()).toBe('recent');
    expect(apiFake.notes).toHaveBeenCalledWith({ sort: 'edited', limit: 1 });
    expect(apiFake.welcome).not.toHaveBeenCalled();
  });
  it('seeds the welcome note for a writer with no notes', async () => {
    apiFake.notes.mockResolvedValue({ notes: [], nextCursor: null, total: 0 });
    apiFake.welcome.mockResolvedValue({ note: meta('w', { isWelcome: true }), created: true });
    expect(await pickHomeNote()).toBe('w');
  });
  it('starts a blank note once the welcome note was used up', async () => {
    apiFake.notes.mockResolvedValue({ notes: [], nextCursor: null, total: 0 });
    apiFake.welcome.mockResolvedValue({ note: meta('w'), created: false });
    apiFake.createNote.mockResolvedValue({ note: meta('blank'), state: '' });
    expect(await pickHomeNote()).toBe('blank');
  });
});

// ===================================================================================
describe('NotePage', () => {
  it('loads the note, resets the session, and composes every part', async () => {
    noteSession.patch({ noteId: 'old', thoughts: [thought('stale', 'old')], activeThoughtId: 'stale' });
    apiFake.note.mockResolvedValue({ note: meta('n1', { readMode: 'ask' }), state: 'AAA=' });
    apiFake.thoughts.mockResolvedValue({ thoughts: [thought('t1', 'n1')] });
    render(<NotePage noteId="n1" />);

    const editor = await screen.findByTestId('editor');
    expect(editor.getAttribute('data-note')).toBe('n1');
    expect(editor.getAttribute('data-doc')).toBe('n1');
    expect(screen.getByTestId('note-title')).toBeTruthy();
    expect(screen.getByTestId('note-header').getAttribute('data-mode')).toBe('ask');
    expect(screen.getByTestId('margin')).toBeTruthy();
    expect(screen.getByTestId('save-status')).toBeTruthy();
    expect(screen.queryByTestId('chat-panel')).toBeNull();

    const s = noteSession.get();
    expect(s.noteId).toBe('n1');
    expect(s.meta?.id).toBe('n1');
    expect(s.thoughts.map((t) => t.id)).toEqual(['t1']);
    expect(s.activeThoughtId).toBeNull();
    expect(readAlongCalls.some(([, m]) => (m as NoteMeta | null)?.id === 'n1')).toBe(true);
    expect(document.title).toContain('A note');
  });

  it('opens the chat from its button and closes it from the panel', async () => {
    apiFake.note.mockResolvedValue({ note: meta('n1'), state: '' });
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    render(<NotePage noteId="n1" />);
    await screen.findByTestId('editor');
    fireEvent.click(screen.getByTestId('chat-button'));
    expect(screen.getByTestId('chat-panel')).toBeTruthy();
    expect(screen.getByTestId('chat-button').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByText('close chat'));
    expect(screen.queryByTestId('chat-panel')).toBeNull();
  });

  it('still opens from this device when the server is unreachable', async () => {
    apiFake.note.mockRejectedValue(new TypeError('Failed to fetch'));
    apiFake.thoughts.mockRejectedValue(new TypeError('Failed to fetch'));
    apiFake.aiStatus.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<NotePage noteId="offline-1" />);
    const editor = await screen.findByTestId('editor');
    expect(editor.getAttribute('data-note')).toBe('offline-1');
    expect(noteSession.get().meta?.id).toBe('offline-1');
    expect(screen.getByTestId('note-header')).toBeTruthy();
  });

  it('shows a calm page for a note that is not there', async () => {
    apiFake.note.mockRejectedValue(new ApiError(404, 'not_found', 'Note not found.', null));
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    render(<NotePage noteId="gone" />);
    expect(await screen.findByText(/isn’t here/)).toBeTruthy();
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(docs).toHaveLength(0);
  });

  it('activates the ?t= thread', async () => {
    apiFake.note.mockResolvedValue({ note: meta('n1'), state: '' });
    apiFake.thoughts.mockResolvedValue({ thoughts: [thought('t7', 'n1')] });
    render(<NotePage noteId="n1" focusThoughtId="t7" />);
    await screen.findByTestId('editor');
    await waitFor(() => expect(noteSession.get().activeThoughtId).toBe('t7'));
  });

  it('flushes then closes the previous doc when switching notes', async () => {
    apiFake.note.mockImplementation(async (id: string) => ({ note: meta(id), state: '' }));
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    const { rerender } = render(<NotePage noteId="a" />);
    await waitFor(() => expect(screen.getByTestId('editor').getAttribute('data-note')).toBe('a'));
    rerender(<NotePage noteId="b" />);
    await waitFor(() => expect(screen.getByTestId('editor').getAttribute('data-doc')).toBe('b'));
    const a = docs.find((d) => d.noteId === 'a')!;
    expect(a.flush).toHaveBeenCalled();
    await waitFor(() => expect(a.destroy).toHaveBeenCalledOnce());
    expect(noteSession.get().noteId).toBe('b');
  });

  it('keeps the chat drawer open when moving to another note', async () => {
    apiFake.note.mockImplementation(async (id: string) => ({ note: meta(id), state: '' }));
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    const { rerender } = render(<NotePage noteId="a" />);
    await screen.findByTestId('editor');
    fireEvent.click(screen.getByTestId('chat-button'));
    rerender(<NotePage noteId="b" />);
    await waitFor(() => expect(screen.getByTestId('editor').getAttribute('data-doc')).toBe('b'));
    expect(screen.getByTestId('chat-panel')).toBeTruthy();
  });

  it('always mounts the voice hint (it hosts auto-speak) and never blocks on it', async () => {
    apiFake.note.mockResolvedValue({ note: meta('n1', { voiceEnabled: false }), state: '' });
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    render(<NotePage noteId="n1" />);
    await screen.findByTestId('editor');
    expect(screen.getByTestId('voice-hint')).toBeTruthy();
  });

  it('shows the name prompt above the note on first run', async () => {
    sessionStore.patch({ onboarded: false });
    apiFake.note.mockResolvedValue({ note: meta('w', { isWelcome: true }), state: '' });
    apiFake.thoughts.mockResolvedValue({ thoughts: [] });
    render(<NotePage noteId="w" />);
    await screen.findByTestId('editor');
    expect(screen.getByTestId('name-prompt')).toBeTruthy();
    fireEvent.click(screen.getByTestId('name-prompt-skip'));
    expect(screen.queryByTestId('name-prompt')).toBeNull();
  });
});

// ===================================================================================
describe('bootSession', () => {
  it('signs in and loads prefs and onboarding', async () => {
    sessionStore.patch({ status: 'loading' });
    apiFake.me.mockResolvedValue({ user: { id: 'u1', email: 'a@b.c', displayName: 'Ada', avatarUrl: null, createdAt: 1 }, providers: { google: false, magicLink: true, dev: true } });
    apiFake.settings.mockResolvedValue({ profile: { displayName: 'Ada', email: 'a@b.c', avatarUrl: null }, prefs: { ...DEFAULT_PREFS, theme: 'dark' }, onboarded: false, hasOwnKey: false });
    await bootSession();
    expect(sessionStore.get()).toMatchObject({ status: 'signedIn', onboarded: false, displayName: 'Ada' });
    expect(sessionStore.get().prefs.theme).toBe('dark');
  });

  it('keeps a known writer signed in when the server is unreachable', async () => {
    sessionStore.patch({ status: 'loading' });
    apiFake.me.mockResolvedValue({ user: { id: 'u1', email: 'a@b.c', displayName: null, avatarUrl: null, createdAt: 1 }, providers: { google: false, magicLink: false, dev: true } });
    apiFake.settings.mockResolvedValue({ profile: { displayName: null, email: 'a@b.c', avatarUrl: null }, prefs: DEFAULT_PREFS, onboarded: true, hasOwnKey: false });
    await bootSession();
    sessionStore.patch({ status: 'loading' });
    apiFake.me.mockRejectedValue(new TypeError('Failed to fetch'));
    await bootSession();
    expect(sessionStore.get().status).toBe('signedIn');
  });

  it('loads the account when a sign-in happens inside the page', async () => {
    sessionStore.patch({ status: 'signedOut', user: null });
    apiFake.settings.mockResolvedValue({ profile: { displayName: 'Bo', email: 'b@b.c', avatarUrl: null }, prefs: DEFAULT_PREFS, onboarded: false, hasOwnKey: false });
    const stop = watchSignIn();
    sessionStore.patch({ status: 'signedIn', user: { id: 'u-in-page', email: 'b@b.c', displayName: 'Bo', avatarUrl: null, createdAt: 1 } });
    await waitFor(() => expect(sessionStore.get().onboarded).toBe(false));
    expect(apiFake.settings).toHaveBeenCalledOnce();
    sessionStore.patch({ ai: aiOk });
    expect(apiFake.settings).toHaveBeenCalledOnce();
    stop();
  });

  it('is signed out when the server says so', async () => {
    sessionStore.patch({ status: 'loading' });
    apiFake.me.mockResolvedValue({ user: null, providers: { google: false, magicLink: true, dev: false } });
    await bootSession();
    expect(sessionStore.get().status).toBe('signedOut');
    expect(sessionStore.get().providers.magicLink).toBe(true);
  });
});
