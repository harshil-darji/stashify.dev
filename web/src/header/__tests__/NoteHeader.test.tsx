// @vitest-environment jsdom
// OWNER: S10 note-header. UI tests for the header row (run: npx vitest run web/src/header).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
import type { AiStatus, NoteMeta, Persona, Thought } from '../../../../shared/types';

const apiMock = vi.hoisted(() => ({
  patchNote: vi.fn(),
  folders: vi.fn(),
  duplicateNote: vi.fn(),
  deleteNote: vi.fn(),
  setThoughtsStatus: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const nav = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../../lib/router', () => nav);

const personasMock = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('../../personas/usePersonas', () => ({
  usePersonas: () => ({ personas: personasMock.list, loading: false, reload: () => {} }),
}));

vi.mock('../../share/ShareDialog', () => ({
  ShareDialog: (p: { noteId: string; onClose(): void }) => (
    <div role="dialog" aria-label="Share" data-testid="share-dialog" data-note={p.noteId}>
      <button type="button" onClick={p.onClose}>
        close share
      </button>
    </div>
  ),
}));

const exp = vi.hoisted(() => ({
  exportMarkdown: vi.fn(() => '# My essay\n\nBody'),
  exportHtml: vi.fn(() => '<h1>My essay</h1>'),
  printPdf: vi.fn(),
  downloadText: vi.fn(),
}));
vi.mock('../../share/exportNote', () => exp);

vi.mock('../../editor/docText', () => ({ docText: () => 'The body of the note.' }));

import { NoteHeader } from '../NoteHeader';
import { noteSession, initialNoteSession } from '../../state/noteSession';
import { sessionStore } from '../../state/session';
import { resetNoteMetaOverrides } from '../noteMeta';
import { wordsOnlyStore } from '../wordsOnly';
import { MODE_COPY } from '../copy';

function persona(id: string, name: string, builtin: boolean): Persona {
  return {
    id,
    ownerId: builtin ? null : 'u1',
    builtin,
    archived: false,
    current: { id: `${id}-v1`, personaId: id, version: 1, name, tagline: `${name} tagline`, approach: '', eagerness: 'balanced', defaultVoice: null, createdAt: 1 },
  };
}

function meta(over: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id: 'n1',
    folderId: null,
    title: 'My essay',
    readMode: 'auto',
    goal: '',
    personaId: null,
    webEnabled: false,
    voiceEnabled: false,
    cowriter: false,
    isWelcome: false,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

const ai = (over: Partial<AiStatus> = {}): AiStatus => ({
  enabled: true,
  provider: 'mock',
  model: null,
  vision: false,
  webSearch: true,
  tts: false,
  message: null,
  usage: { used: 0, limit: null, remaining: null, periodStart: 0 },
  ...over,
});

/** Server echo: returns the stored note with the patch applied. */
function echoPatch() {
  apiMock.patchNote.mockImplementation(async (id: string, patch: Partial<NoteMeta>) => ({
    note: { ...(noteSession.get().meta ?? meta({ id })), ...patch },
  }));
}

function openNote(m: NoteMeta, editor: Editor | null = { fake: true } as unknown as Editor) {
  noteSession.set({ ...initialNoteSession, noteId: m.id, meta: m, editor });
  return render(<NoteHeader note={m} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetNoteMetaOverrides();
  wordsOnlyStore.set({ byNote: {} });
  localStorage.clear();
  personasMock.list = [persona('p-close', 'Close reader', true), persona('p-skeptic', 'Skeptic', true), persona('p-mine', 'My coach', false)];
  sessionStore.patch({ ai: ai() });
  echoPatch();
  apiMock.folders.mockResolvedValue({ folders: [{ id: 'f1', name: 'Ideas', sortOrder: 0, createdAt: 1 }] });
});

afterEach(() => {
  cleanup();
  noteSession.set({ ...initialNoteSession });
  document.documentElement.removeAttribute('data-words-only');
});

describe('NoteHeader', () => {
  it('renders every frozen test id with labelled controls', () => {
    openNote(meta());
    for (const id of ['mode-picker', 'goal', 'persona-picker', 'web-toggle', 'voice-toggle', 'share-button']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    expect(screen.getByRole('textbox', { name: 'Goal for this note' })).toBe(screen.getByTestId('goal'));
    expect(screen.getByTestId('mode-picker').textContent).toContain(MODE_COPY.auto.label);
    // Null persona shows the default built-in.
    expect(screen.getByTestId('persona-picker').textContent).toContain('Close reader');
  });

  it('mode picker lists both modes with descriptions and persists the choice', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const btn = screen.getByTestId('mode-picker');
    await user.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText(MODE_COPY.ask.description)).toBeTruthy();
    // The checked option gets focus on open.
    expect(document.activeElement).toBe(screen.getByTestId('mode-option-auto'));
    await user.click(screen.getByTestId('mode-option-ask'));
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { readMode: 'ask' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(btn.textContent).toContain(MODE_COPY.ask.label);
    expect(btn.getAttribute('data-mode')).toBe('ask');
    await waitFor(() => expect(noteSession.get().meta?.readMode).toBe('ask'));
    expect(document.activeElement).toBe(btn);
  });

  it('menus work from the keyboard and Escape returns focus without bubbling', async () => {
    const user = userEvent.setup();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    openNote(meta());
    const btn = screen.getByTestId('mode-picker');
    btn.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('mode-option-auto'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId('mode-option-ask'));
    await user.keyboard('{ArrowDown}'); // wraps
    expect(document.activeElement).toBe(screen.getByTestId('mode-option-auto'));
    outer.mockClear();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outer);
    expect(apiMock.patchNote).not.toHaveBeenCalled();
  });

  it('a click outside closes a menu', async () => {
    const user = userEvent.setup();
    openNote(meta());
    await user.click(screen.getByTestId('persona-picker'));
    expect(screen.getByRole('menu')).toBeTruthy();
    await user.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('persona picker saves the chosen reviewer and offers to manage them', async () => {
    const user = userEvent.setup();
    openNote(meta());
    await user.click(screen.getByTestId('persona-picker'));
    expect(screen.getByText('Skeptic tagline')).toBeTruthy();
    await user.click(screen.getByTestId('persona-option-p-mine'));
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { personaId: 'p-mine' });
    expect(screen.getByTestId('persona-picker').textContent).toContain('My coach');

    await user.click(screen.getByTestId('persona-picker'));
    expect(screen.getByTestId('persona-option-p-mine').getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('menuitem', { name: /Manage reviewers/ }));
    expect(nav.navigate).toHaveBeenCalledWith('/settings/reviewers?from=n1');
  });

  it('goal: examples show while editing, Enter saves, Escape undoes', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const goal = screen.getByTestId('goal') as HTMLTextAreaElement;
    await user.click(goal);
    const examples = screen.getAllByTestId('goal-example');
    expect(examples.map((e) => e.textContent)).toContain("Quiz me, don't give me answers.");

    await user.type(goal, 'Quiz me, don’t give me answers{Enter}');
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { goal: 'Quiz me, don’t give me answers' });
    expect(apiMock.patchNote).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByTestId('goal-example')).toHaveLength(0);
    await waitFor(() => expect(noteSession.get().meta?.goal).toBe('Quiz me, don’t give me answers'));

    await user.click(goal);
    await user.type(goal, ' and more');
    await user.keyboard('{Escape}');
    expect(goal.value).toBe('Quiz me, don’t give me answers');
    expect(apiMock.patchNote).toHaveBeenCalledTimes(1);
  });

  it('goal: clicking an example uses it; typing saves after a pause without blur', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const goal = screen.getByTestId('goal') as HTMLTextAreaElement;
    await user.click(goal);
    await user.click(screen.getAllByTestId('goal-example')[1]);
    expect(apiMock.patchNote).toHaveBeenLastCalledWith('n1', { goal: 'Just let me vent. No advice.' });
    expect(document.activeElement).toBe(goal); // focus stayed in the field

    vi.useFakeTimers();
    try {
      fireEvent.change(goal, { target: { value: 'Check my maths' } });
      expect(apiMock.patchNote).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(800);
      });
      expect(apiMock.patchNote).toHaveBeenLastCalledWith('n1', { goal: 'Check my maths' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('goal: clear button empties it', async () => {
    const user = userEvent.setup();
    openNote(meta({ goal: 'Be blunt.' }));
    await user.click(screen.getByRole('button', { name: 'Clear goal' }));
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { goal: '' });
    expect((screen.getByTestId('goal') as HTMLTextAreaElement).value).toBe('');
  });

  it('Co-writer toggle saves on the note and shows a chip that turns it off', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const toggle = screen.getByTestId('cowriter-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('cowriter-chip')).toBeNull();
    await user.click(toggle);
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { cowriter: true });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const chip = screen.getByTestId('cowriter-chip');
    expect(chip.textContent).toMatch(/Co-writer is on/);
    await user.click(within(chip).getByRole('button', { name: 'Turn off' }));
    expect(apiMock.patchNote).toHaveBeenLastCalledWith('n1', { cowriter: false });
    expect(screen.getByTestId('cowriter-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('cowriter-chip')).toBeNull();
  });

  it('voice and web toggles persist and report their state', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const voice = screen.getByTestId('voice-toggle');
    const web = screen.getByTestId('web-toggle');
    expect(voice.getAttribute('aria-pressed')).toBe('false');
    await user.click(voice);
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { voiceEnabled: true });
    expect(voice.getAttribute('aria-pressed')).toBe('true');
    await user.click(web);
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { webEnabled: true });
    expect(web.getAttribute('aria-pressed')).toBe('true');
  });

  it('web toggle is disabled with a reason when the server has no web search', async () => {
    const user = userEvent.setup();
    sessionStore.patch({ ai: ai({ webSearch: false }) });
    openNote(meta({ webEnabled: true }));
    const web = screen.getByTestId('web-toggle');
    expect(web.getAttribute('aria-disabled')).toBe('true');
    expect(web.getAttribute('aria-pressed')).toBe('false');
    const descId = web.getAttribute('aria-describedby')!;
    expect(document.getElementById(descId)?.textContent).toMatch(/isn’t set up on this server/);
    await user.click(web);
    expect(apiMock.patchNote).not.toHaveBeenCalled();
  });

  it('a failed save rolls back and says so calmly', async () => {
    const user = userEvent.setup();
    apiMock.patchNote.mockRejectedValueOnce(new Error('offline'));
    openNote(meta());
    const voice = screen.getByTestId('voice-toggle');
    await user.click(voice);
    await waitFor(() => expect(voice.getAttribute('aria-pressed')).toBe('false'));
    expect(screen.getByText(/didn’t save/)).toBeTruthy();
    expect(noteSession.get().meta?.voiceEnabled).toBe(false);
  });

  it('keeps confirmed values when noteSession holds no meta for this note', async () => {
    const user = userEvent.setup();
    noteSession.set({ ...initialNoteSession });
    const m = meta();
    apiMock.patchNote.mockImplementation(async (_id: string, patch: Partial<NoteMeta>) => ({ note: { ...m, ...patch } }));
    render(<NoteHeader note={m} />);
    await user.click(screen.getByTestId('voice-toggle'));
    await waitFor(() => expect(apiMock.patchNote).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByTestId('voice-toggle').getAttribute('aria-pressed')).toBe('true');
  });

  it('share opens the share dialog and returns focus on close', async () => {
    const user = userEvent.setup();
    openNote(meta());
    const share = screen.getByTestId('share-button');
    await user.click(share);
    const dlg = screen.getByTestId('share-dialog');
    expect(dlg.getAttribute('data-note')).toBe('n1');
    expect(share.getAttribute('aria-expanded')).toBe('true');
    await user.click(screen.getByText('close share'));
    expect(screen.queryByTestId('share-dialog')).toBeNull();
    expect(document.activeElement).toBe(share);
  });

  it('"Only my words" hides AI marks, persists per note in this browser', async () => {
    const user = userEvent.setup();
    const first = openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    const item = screen.getByTestId('header-words-only');
    expect(item.getAttribute('aria-checked')).toBe('false');
    await user.click(item);
    expect(document.documentElement.hasAttribute('data-words-only')).toBe(true);
    expect(screen.getByTestId('words-only-chip')).toBeTruthy();
    first.unmount();
    expect(document.documentElement.hasAttribute('data-words-only')).toBe(false);

    // Fresh store (as after a reload): read back from localStorage.
    wordsOnlyStore.set({ byNote: {} });
    const again = openNote(meta());
    expect(document.documentElement.hasAttribute('data-words-only')).toBe(true);
    again.unmount();

    // Another note is unaffected.
    openNote(meta({ id: 'n2' }));
    expect(document.documentElement.hasAttribute('data-words-only')).toBe(false);
    cleanup();

    openNote(meta());
    await user.click(screen.getByRole('button', { name: 'Show notes' }));
    expect(document.documentElement.hasAttribute('data-words-only')).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('exports Markdown as a .md download named after the title, honouring only-my-words', async () => {
    const user = userEvent.setup();
    openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-export-md'));
    expect(exp.exportMarkdown).toHaveBeenCalledWith(expect.anything(), { title: 'My essay', justMyWords: false, withThoughts: true });
    expect(exp.downloadText).toHaveBeenCalledWith('My essay.md', 'text/markdown;charset=utf-8', '# My essay\n\nBody');

    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-words-only'));
    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-export-html'));
    expect(exp.exportHtml).toHaveBeenCalledWith(expect.anything(), { title: 'My essay', justMyWords: true, withThoughts: false });
    expect(exp.downloadText).toHaveBeenLastCalledWith('My essay.html', 'text/html;charset=utf-8', '<h1>My essay</h1>');

    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-export-pdf'));
    expect(exp.printPdf).toHaveBeenCalled();
  });

  it('export items are disabled until the editor exists', async () => {
    const user = userEvent.setup();
    openNote(meta(), null);
    await user.click(screen.getByTestId('header-more'));
    expect((screen.getByTestId('header-export-md') as HTMLButtonElement).disabled).toBe(true);
  });

  it('copies title and text to the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('My essay\n\nThe body of the note.\n'));
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('moves the note to a folder', async () => {
    const user = userEvent.setup();
    openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-move'));
    const option = await screen.findByRole('menuitemradio', { name: 'Ideas' });
    expect(screen.getByRole('menuitemradio', { name: 'No folder' }).getAttribute('aria-checked')).toBe('true');
    await user.click(option);
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { folderId: 'f1' });
  });

  it('duplicates and opens the copy', async () => {
    const user = userEvent.setup();
    apiMock.duplicateNote.mockResolvedValue({ note: meta({ id: 'n9' }), state: '' });
    openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    await user.click(screen.getByTestId('header-duplicate'));
    await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith('/n/n9'));
  });

  it('delete asks for a second click, then leaves for the library', async () => {
    const user = userEvent.setup();
    apiMock.deleteNote.mockResolvedValue({ ok: true });
    openNote(meta());
    await user.click(screen.getByTestId('header-more'));
    const del = screen.getByTestId('header-delete');
    await user.click(del);
    expect(apiMock.deleteNote).not.toHaveBeenCalled();
    expect(del.textContent).toMatch(/again/);
    await user.click(del);
    await waitFor(() => expect(apiMock.deleteNote).toHaveBeenCalledWith('n1'));
    expect(nav.navigate).toHaveBeenCalledWith('/library');
  });

  it('a stale response never overwrites a newer choice', async () => {
    const user = userEvent.setup();
    const resolvers: ((v: unknown) => void)[] = [];
    apiMock.patchNote.mockImplementation(
      (_id: string, patch: Partial<NoteMeta>) =>
        new Promise((res) => resolvers.push(() => res({ note: { ...meta(), ...patch } }))),
    );
    openNote(meta());
    await user.click(screen.getByTestId('mode-picker'));
    await user.click(screen.getByTestId('mode-option-ask'));
    await user.click(screen.getByTestId('mode-picker'));
    await user.click(screen.getByTestId('mode-option-auto'));
    // Second request answers first, then the first (stale) one.
    await act(async () => resolvers[1]({}));
    await act(async () => resolvers[0]({}));
    expect(screen.getByTestId('mode-picker').getAttribute('data-mode')).toBe('auto');
    expect(noteSession.get().meta?.readMode).toBe('auto');
  });
});

describe('margin menu (Resolve all, Dismiss all, Clear and go quiet)', () => {
  function thought(id: string, p: Partial<Thought> = {}): Thought {
    return {
      id, noteId: 'n1', kind: 'question', status: 'open', pinned: false, origin: 'read', quote: `quote ${id}`,
      blockId: null, occurrence: 0, personaId: null, personaVersionId: null, createdAt: 1, updatedAt: 1, messages: [],
      ...p,
    };
  }
  function withThoughts(m: NoteMeta, list: Thought[]) {
    const r = openNote(m);
    act(() => noteSession.patch({ thoughts: list }));
    return r;
  }
  const statuses = () => noteSession.get().thoughts.map((t) => `${t.id}:${t.status}`);

  beforeEach(() => {
    apiMock.setThoughtsStatus.mockImplementation(async (_n: string, b: { ids: string[]; status: Thought['status'] }) => ({
      thoughts: noteSession.get().thoughts.filter((t) => b.ids.includes(t.id)).map((t) => ({ ...t, status: b.status })),
    }));
  });

  it('is hidden while nothing is open, and counts open notes but not pinned ones', () => {
    withThoughts(meta(), [thought('p', { pinned: true }), thought('r', { status: 'resolved' })]);
    expect(screen.queryByTestId('margin-menu')).toBeNull();
    act(() => noteSession.patch({ thoughts: [...noteSession.get().thoughts, thought('a'), thought('b'), thought('c')] }));
    const btn = screen.getByTestId('margin-menu');
    expect(btn.textContent).toContain('3 open');
    expect(btn.getAttribute('aria-label')).toBe('Margin notes: 3 open');
  });

  it('Resolve all settles the open notes, keeps the pinned one, and hides itself', async () => {
    const user = userEvent.setup();
    withThoughts(meta(), [thought('a'), thought('b'), thought('p', { pinned: true })]);
    await user.click(screen.getByTestId('margin-menu'));
    expect(within(screen.getByRole('menu')).getAllByText(/Pinned notes stay/)).toHaveLength(2);
    await user.click(screen.getByTestId('margin-resolve-all'));
    expect(apiMock.setThoughtsStatus).toHaveBeenCalledWith('n1', { ids: ['a', 'b'], status: 'resolved' });
    expect(statuses()).toEqual(['a:resolved', 'b:resolved', 'p:open']);
    expect(screen.queryByTestId('margin-menu')).toBeNull();
    expect(apiMock.patchNote).not.toHaveBeenCalled();
  });

  it('Dismiss all dismisses without changing how the note reads', async () => {
    const user = userEvent.setup();
    withThoughts(meta(), [thought('a'), thought('b')]);
    await user.click(screen.getByTestId('margin-menu'));
    await user.click(screen.getByTestId('margin-dismiss-all'));
    expect(statuses()).toEqual(['a:dismissed', 'b:dismissed']);
    expect(apiMock.patchNote).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode-picker').getAttribute('data-mode')).toBe('auto');
  });

  it('Clear and go quiet dismisses them all and switches to only when asked; Undo brings both back', async () => {
    const user = userEvent.setup();
    withThoughts(meta(), [thought('a'), thought('b')]);
    await user.click(screen.getByTestId('margin-menu'));
    await user.click(screen.getByTestId('margin-go-quiet'));
    expect(apiMock.patchNote).toHaveBeenCalledWith('n1', { readMode: 'ask' });
    expect(statuses()).toEqual(['a:dismissed', 'b:dismissed']);
    await waitFor(() => expect(screen.getByTestId('mode-picker').getAttribute('data-mode')).toBe('ask'));

    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(document.body.textContent).toContain('Dismissed 2 notes. Quiet until you ask.');
    await user.click(undo);
    await waitFor(() => expect(statuses()).toEqual(['a:open', 'b:open']));
    await waitFor(() => expect(apiMock.patchNote).toHaveBeenLastCalledWith('n1', { readMode: 'auto' }));
    await waitFor(() => expect(screen.getByTestId('mode-picker').getAttribute('data-mode')).toBe('auto'));
  });

  it('offers no go-quiet item when the note is already quiet', async () => {
    const user = userEvent.setup();
    withThoughts(meta({ readMode: 'ask' }), [thought('a')]);
    await user.click(screen.getByTestId('margin-menu'));
    expect(screen.queryByTestId('margin-go-quiet')).toBeNull();
    expect(screen.getByTestId('margin-dismiss-all').textContent).toContain('Clear the open note away.');
  });
});
