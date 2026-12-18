// @vitest-environment jsdom
// S09 threads-ui: AiText safety + Markdown subset, and every ThreadCard action.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Source, Thought, ThoughtMessage } from '../../shared/types';

// ---- collaborators from other slices are mocked at their frozen boundaries ----
const replyInThread = vi.fn(async (_id: string, _text: string) => {});
vi.mock('../../web/src/ai/actions', () => ({
  replyInThread: (id: string, text: string) => replyInThread(id, text),
  askAboutSelection: vi.fn(),
  visualizeSelection: vi.fn(),
}));

const speakText = vi.fn(async (_t: string) => {});
const stopSpeaking = vi.fn();
vi.mock('../../web/src/voice/speak', () => ({
  speakText: (t: string) => speakText(t),
  stopSpeaking: () => stopSpeaking(),
}));

vi.mock('../../web/src/diagrams/DiagramView', () => ({
  DiagramView: (p: { svg: string; caption?: string }) => (
    <figure data-testid="diagram" data-svg-length={p.svg.length}>
      {p.caption}
    </figure>
  ),
}));

const navigate = vi.fn();
vi.mock('../../web/src/lib/router', () => ({ navigate: (to: string) => navigate(to) }));

const patchThought = vi.fn();
const thoughtToNote = vi.fn();
vi.mock('../../web/src/lib/api', () => ({
  api: {
    patchThought: (id: string, b: unknown) => patchThought(id, b),
    thoughtToNote: (id: string) => thoughtToNote(id),
  },
}));

import { AiText } from '../../web/src/threads/AiText';
import { ThreadCard } from '../../web/src/threads/ThreadCard';
import { setThoughtStatus, togglePin } from '../../web/src/threads/actions';
import { aiPlainText, linkifyPlain, parseInline, safeHref } from '../../web/src/threads/markdown';
import { resetToasts } from '../../web/src/threads/toast';
import { markStreaming } from '../../web/src/threads/streaming';
import { initialNoteSession, noteSession, upsertThoughts } from '../../web/src/state/noteSession';
import { sessionStore } from '../../web/src/state/session';

// ---------- fixtures ----------
const NOW = Date.now();
let seq = 0;
function msg(p: Partial<ThoughtMessage> & { author: 'ai' | 'user'; text: string }): ThoughtMessage {
  seq += 1;
  return { id: `m${seq}`, thoughtId: 't1', svg: null, sources: [], createdAt: NOW - 60_000 + seq, ...p };
}
function thought(p: Partial<Thought> = {}): Thought {
  return {
    id: 't1',
    noteId: 'n1',
    kind: 'question',
    status: 'open',
    pinned: false,
    origin: 'read',
    quote: 'The wall is visible from the Moon.',
    blockId: 'b1',
    occurrence: 0,
    personaId: null,
    personaVersionId: null,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 3_600_000,
    messages: [msg({ author: 'ai', text: 'How wide is it, compared with what an eye can resolve from that far?' })],
    ...p,
  };
}

/** Renders the card bound to the store, like the margin does (hidden once resolved/dismissed unless pinned). */
import { useStore } from '../../web/src/lib/store';
function LiveCard({ variant = 'margin' as const, readOnly = false }: { variant?: 'margin' | 'inline' | 'popover' | 'share'; readOnly?: boolean }) {
  const t = useStore(noteSession, (s) => s.thoughts.find((x) => x.id === 't1') ?? null);
  const active = useStore(noteSession, (s) => s.activeThoughtId === 't1');
  if (!t || (t.status !== 'open' && !t.pinned)) return null;
  return <ThreadCard thought={t} active={active} variant={variant} readOnly={readOnly} />;
}

function setup(t: Thought = thought(), active = false) {
  noteSession.set({ ...initialNoteSession, noteId: 'n1', thoughts: [t], activeThoughtId: active ? t.id : null });
  return render(<LiveCard />);
}

const current = () => noteSession.get().thoughts.find((x) => x.id === 't1')!;

beforeEach(() => {
  seq = 0;
  replyInThread.mockClear();
  speakText.mockClear();
  stopSpeaking.mockClear();
  navigate.mockClear();
  patchThought.mockReset();
  thoughtToNote.mockReset();
  patchThought.mockImplementation(async (id: string, b: { status?: string; pinned?: boolean }) => ({
    thought: { ...current(), ...b, id, updatedAt: Date.now() },
  }));
  sessionStore.patch({ ai: null });
});

afterEach(() => {
  cleanup();
  act(() => resetToasts());
  noteSession.set({ ...initialNoteSession });
});

// ======================================================================
describe('AiText: safety', () => {
  it('never renders raw HTML from model text (<img onerror>)', () => {
    const evil = 'Look <img src=x onerror="window.__pwned=1"> here <script>window.__pwned=2</script>';
    const { container } = render(<AiText text={evil} />);
    const root = screen.getByTestId('ai-text');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    // The markup is shown as literal text.
    expect(root.textContent).toContain('<img src=x onerror="window.__pwned=1">');
    expect(root.innerHTML).toContain('&lt;img');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('drops javascript:, data: and relative link targets but keeps the words', () => {
    const { container } = render(
      <AiText text={'[one](javascript:alert(1)) [two](data:text/html,hi) [three](/settings) [four](JaVaScRiPt:x)'} />,
    );
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(screen.getByTestId('ai-text').textContent).toContain('one two three four');
  });

  it('rejects unsafe hrefs in safeHref', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(' https://example.org/a ')).toBe('https://example.org/a');
    expect(safeHref('https://user:pw@example.org')).toBeNull();
    expect(safeHref('//evil.com')).toBeNull();
  });

  it('does not treat HTML entities or attribute-looking text specially', () => {
    const { container } = render(<AiText text={'&lt;b&gt; and <a href="javascript:1">x</a>'} />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByTestId('ai-text').textContent).toContain('&lt;b&gt;');
  });
});

describe('AiText: Markdown subset', () => {
  it('renders emphasis, code, lists, paragraphs and safe links', () => {
    const md = 'First **bold** and *soft* and `x = 1`.\n\n- one\n- two\n\n1. alpha\n2. beta\n\nSee [the map](https://example.org/map).';
    const { container } = render(<AiText text={md} />);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('em')?.textContent).toBe('soft');
    expect(container.querySelector('code')?.textContent).toBe('x = 1');
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelectorAll('ol > li')).toHaveLength(2);
    expect(container.querySelectorAll('p').length).toBeGreaterThanOrEqual(2);
    const a = container.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.org/map');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('keeps snake_case words intact and renders code fences as preformatted text', () => {
    const { container } = render(<AiText text={'use my_var_name here\n\n```js\nconst a = "<b>";\n```'} />);
    expect(container.querySelector('em')).toBeNull();
    expect(container.querySelector('pre code')?.textContent).toBe('const a = "<b>";');
    expect(container.querySelector('b')).toBeNull();
  });

  it('turns bare http(s) URLs into links', () => {
    const nodes = parseInline('see https://example.org/x, then stop');
    expect(nodes.some((n) => n.t === 'link' && n.href === 'https://example.org/x')).toBe(true);
  });

  it('shows a streaming state while text arrives', () => {
    const { rerender } = render(<AiText text="Half a thou" streaming />);
    const root = screen.getByTestId('ai-text');
    expect(root.getAttribute('aria-busy')).toBe('true');
    expect(root.className).toContain('is-streaming');
    expect(root.querySelectorAll('.ai-w').length).toBeGreaterThan(0); // words ink in
    rerender(<AiText text="Half a thought, finished." />);
    expect(screen.getByTestId('ai-text').getAttribute('aria-busy')).toBeNull();
  });

  it('plain text drops Markdown and, for speech, citations', () => {
    expect(aiPlainText('A **bold** claim [1].', { citations: false })).toBe('A bold claim.');
    expect(aiPlainText('- a\n- b')).toBe('• a\n• b');
  });
});

describe('AiText: citations', () => {
  const sources: Source[] = [
    { n: 1, url: 'https://example.org/search/wall', title: 'Wall facts' },
    { n: 2, url: 'javascript:alert(1)', title: 'Bad source' },
  ];

  it('links [n] to the matching source as a superscript', () => {
    const { container } = render(<AiText text="It is narrow [1]. Really [2]. Maybe [3]." sources={sources} />);
    const sups = container.querySelectorAll('sup.ai-cite a');
    expect(sups).toHaveLength(1);
    const a = sups[0] as HTMLAnchorElement;
    expect(a.textContent).toBe('1');
    expect(a.getAttribute('href')).toBe('https://example.org/search/wall');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('aria-label')).toContain('Wall facts');
    // Unsafe or unknown sources stay as plain text.
    const text = screen.getByTestId('ai-text').textContent!;
    expect(text).toContain('[2]');
    expect(text).toContain('[3]');
  });

  it('does not mistake a Markdown link for a citation', () => {
    const { container } = render(<AiText text="[1](https://example.org/one)" sources={sources} />);
    expect(container.querySelector('sup')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.org/one');
  });
});

// ======================================================================
describe('ThreadCard', () => {
  it('renders AI text in the serif component and user replies as plain text', () => {
    setup(
      thought({
        messages: [
          msg({ author: 'ai', text: 'Is that **true**?' }),
          msg({ author: 'user', text: 'I think <b>so</b>' }),
          msg({ author: 'ai', text: 'What would show it?' }),
        ],
      }),
      true,
    );
    const card = screen.getByTestId('thread');
    expect(within(card).getAllByTestId('ai-text')).toHaveLength(2);
    expect(card.querySelector('.thread-user-text')?.textContent).toBe('I think <b>so</b>');
    expect(card.querySelector('b')).toBeNull();
  });

  it('a collapsed card shows only the opening and counts the rest', () => {
    setup(
      thought({
        messages: [msg({ author: 'ai', text: 'Opening question?' }), msg({ author: 'user', text: 'reply' }), msg({ author: 'ai', text: 'More.' })],
      }),
    );
    const card = screen.getByTestId('thread');
    expect(within(card).getAllByTestId('ai-text')).toHaveLength(1);
    expect(card.textContent).toContain('2 more messages');
  });

  it('clicking activates; Escape collapses', async () => {
    const user = userEvent.setup();
    setup();
    const card = screen.getByTestId('thread');
    await user.click(within(card).getByTestId('ai-text'));
    expect(noteSession.get().activeThoughtId).toBe('t1');
    expect(screen.getByTestId('thread-reply').tagName).toBe('TEXTAREA');
    screen.getByTestId('thread-reply').focus();
    await user.keyboard('{Escape}');
    expect(noteSession.get().activeThoughtId).toBeNull();
  });

  it('Enter on a focused card activates it (keyboard access)', () => {
    setup();
    const card = screen.getByTestId('thread');
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(noteSession.get().activeThoughtId).toBe('t1');
  });

  it('the Reply button on a collapsed card opens and focuses the reply box', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByTestId('thread-reply'));
    expect(noteSession.get().activeThoughtId).toBe('t1');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('thread-reply')));
  });

  it('Enter sends a reply; Shift+Enter adds a newline', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    const box = screen.getByTestId('thread-reply') as HTMLTextAreaElement;
    await user.click(box);
    await user.type(box, 'first line{Shift>}{Enter}{/Shift}second');
    expect(replyInThread).not.toHaveBeenCalled();
    expect(box.value).toBe('first line\nsecond');
    await user.keyboard('{Enter}');
    expect(replyInThread).toHaveBeenCalledWith('t1', 'first line\nsecond');
    await waitFor(() => expect(box.value).toBe(''));
  });

  it('a failed reply puts the text back in the box', async () => {
    replyInThread.mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    setup(thought(), true);
    const box = screen.getByTestId('thread-reply') as HTMLTextAreaElement;
    await user.type(box, 'keep me{Enter}');
    await waitFor(() => expect(box.value).toBe('keep me'));
    expect(await screen.findByText(/didn't go through/)).toBeTruthy();
  });

  it('does not send while AI is off, and says why', async () => {
    sessionStore.patch({
      ai: { enabled: false, provider: 'none', model: null, vision: false, webSearch: false, tts: false, message: 'AI is off on this server.', usage: { used: 0, limit: null, remaining: null, periodStart: 0 } },
    });
    const user = userEvent.setup();
    setup(thought(), true);
    await user.type(screen.getByTestId('thread-reply'), 'hello{Enter}');
    expect(replyInThread).not.toHaveBeenCalled();
    expect(screen.getByText('AI is off on this server.')).toBeTruthy();
    expect((screen.getByTestId('thread-reply-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Resolve hides the card and offers Undo', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    await user.click(screen.getByTestId('thread-resolve'));
    expect(patchThought).toHaveBeenCalledWith('t1', { status: 'resolved' });
    expect(current().status).toBe('resolved');
    expect(noteSession.get().activeThoughtId).toBeNull();
    expect(screen.queryByTestId('thread')).toBeNull();
    await user.click(await screen.findByTestId('thread-toast-action'));
    await waitFor(() => expect(current().status).toBe('open'));
    expect(patchThought).toHaveBeenLastCalledWith('t1', { status: 'open' });
    expect(screen.getByTestId('thread')).toBeTruthy();
  });

  it('Dismiss hides the card with a 5s undo toast', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    await user.click(screen.getByTestId('thread-dismiss'));
    expect(patchThought).toHaveBeenCalledWith('t1', { status: 'dismissed' });
    expect(current().status).toBe('dismissed');
    expect(screen.queryByTestId('thread')).toBeNull();
    const toast = await screen.findByTestId('thread-toast');
    expect(toast.textContent).toContain('dismissed');
    await user.click(within(toast).getByTestId('thread-toast-action'));
    await waitFor(() => expect(current().status).toBe('open'));
  });

  it('the dismiss toast goes away on its own after 5s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup(thought(), true);
      fireEvent.click(screen.getByTestId('thread-dismiss'));
      await act(async () => {});
      expect(screen.getByTestId('thread-toast')).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(5100);
      });
      expect(screen.queryByTestId('thread-toast')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Pin toggles and keeps a resolved card visible', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    const pin = screen.getByTestId('thread-pin');
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    await user.click(pin);
    expect(patchThought).toHaveBeenCalledWith('t1', { pinned: true });
    expect(current().pinned).toBe(true);
    expect(screen.getByTestId('thread-pin').getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByTestId('thread-resolve'));
    expect(current().status).toBe('resolved');
    expect(screen.getByTestId('thread')).toBeTruthy(); // still visible because pinned
    expect(screen.getByTestId('thread-resolve').getAttribute('aria-label')).toBe('Reopen');
  });

  it('rolls back an optimistic change when the server refuses it', async () => {
    patchThought.mockRejectedValue(new Error('500'));
    noteSession.set({ ...initialNoteSession, thoughts: [thought()] });
    await setThoughtStatus('t1', 'dismissed');
    expect(current().status).toBe('open');
    await togglePin('t1');
    expect(current().pinned).toBe(false);
    expect(await screen.findByText(/didn't save/)).toBeTruthy();
  });

  it('applies the change before the server answers (optimistic)', async () => {
    let resolve!: (v: unknown) => void;
    patchThought.mockImplementation(() => new Promise((r) => (resolve = r)));
    noteSession.set({ ...initialNoteSession, thoughts: [thought()] });
    const p = togglePin('t1');
    expect(current().pinned).toBe(true);
    resolve({ thought: { ...current(), pinned: true } });
    await p;
    expect(current().pinned).toBe(true);
  });

  it('overflow: Copy puts the thread on the clipboard', async () => {
    const user = userEvent.setup(); // installs its own clipboard stub, so ours goes on after
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup(thought(), true);
    await user.click(screen.getByTestId('thread-more'));
    expect(screen.getByRole('menu')).toBeTruthy();
    await user.click(screen.getByTestId('thread-copy'));
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('The wall is visible from the Moon.');
    expect(copied).toContain('How wide is it');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('overflow: Read aloud speaks the AI words without citation markers', async () => {
    const user = userEvent.setup();
    setup(thought({ messages: [msg({ author: 'ai', text: 'It is **narrow** [1].', sources: [{ n: 1, url: 'https://example.org/a', title: 'A' }] })] }), true);
    await user.click(screen.getByTestId('thread-more'));
    await user.click(screen.getByTestId('thread-speak'));
    expect(speakText).toHaveBeenCalledWith('It is narrow.');
  });

  it('overflow: Turn into a note opens the new note', async () => {
    thoughtToNote.mockResolvedValue({ note: { id: 'n2' }, state: '' });
    const user = userEvent.setup();
    setup(thought(), true);
    await user.click(screen.getByTestId('thread-more'));
    await user.click(screen.getByTestId('thread-to-note'));
    expect(thoughtToNote).toHaveBeenCalledWith('t1');
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/n/n2'));
  });

  it('overflow: Full screen opens a reading view that Escape closes', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    await user.click(screen.getByTestId('thread-more'));
    await user.click(screen.getByTestId('thread-expand'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('The wall is visible from the Moon.')).toBeTruthy();
    expect(within(dialog).getByTestId('thread-reply')).toBeTruthy();
    expect(screen.getAllByTestId('thread-reply')).toHaveLength(1); // no duplicate box in the margin
    expect(document.activeElement).toBe(within(dialog).getByTestId('thread-collapse'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(noteSession.get().activeThoughtId).toBe('t1'); // Escape left full screen only
  });

  it('menu supports arrow keys and Escape returns focus to the button', async () => {
    const user = userEvent.setup();
    setup(thought(), true);
    const more = screen.getByTestId('thread-more');
    await user.click(more);
    expect(document.activeElement).toBe(screen.getByTestId('thread-copy'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByTestId('thread-speak'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByTestId('thread-expand'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(noteSession.get().activeThoughtId).toBe('t1');
  });

  it('lists sources and links citations to them', () => {
    setup(
      thought({
        messages: [
          msg({
            author: 'ai',
            text: 'Astronauts say no [1].',
            sources: [{ n: 1, url: 'https://example.org/search/moon', title: 'Moon views' }],
          }),
        ],
      }),
      true,
    );
    const list = screen.getByTestId('thread-sources');
    const link = within(list).getByRole('link', { name: 'Moon views' });
    expect(link.getAttribute('href')).toBe('https://example.org/search/moon');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByTestId('thread').querySelector('sup a')?.getAttribute('href')).toBe('https://example.org/search/moon');
  });

  it('renders diagrams through DiagramView', () => {
    setup(thought({ kind: 'sketch', messages: [msg({ author: 'ai', text: 'Scale', svg: '<svg viewBox="0 0 10 10"></svg>' })] }), true);
    const d = screen.getByTestId('diagram');
    expect(d.textContent).toBe('Scale');
    expect(screen.queryByTestId('ai-text')).toBeNull();
  });

  it('shows a thinking line for an empty AI message, then streams words in', () => {
    const m = msg({ author: 'ai', text: '' });
    setup(thought({ messages: [msg({ author: 'ai', text: 'Q?' }), msg({ author: 'user', text: 'why' }), m] }), true);
    expect(screen.getByRole('status', { name: 'Thinking' })).toBeTruthy();
    act(() => {
      markStreaming(m.id, true);
      upsertThoughts([{ ...current(), messages: current().messages.map((x) => (x.id === m.id ? { ...x, text: 'Because the' } : x)) }]);
    });
    expect(screen.queryByRole('status', { name: 'Thinking' })).toBeNull();
    const last = screen.getAllByTestId('ai-text').at(-1)!;
    expect(last.getAttribute('aria-busy')).toBe('true');
    expect(last.querySelectorAll('.ai-w').length).toBe(2);
    act(() => markStreaming(m.id, false));
    expect(screen.getAllByTestId('ai-text').at(-1)!.getAttribute('aria-busy')).toBeNull();
  });

  it('model text inside a thread cannot inject HTML', () => {
    setup(thought({ messages: [msg({ author: 'ai', text: '<img src=x onerror=alert(1)><iframe src="https://evil.example"></iframe>' })] }), true);
    const card = screen.getByTestId('thread');
    expect(card.querySelector('img, iframe, [onerror]')).toBeNull();
    expect(card.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('the share variant is read-only', () => {
    noteSession.set({ ...initialNoteSession, thoughts: [] });
    render(<ThreadCard thought={thought({ messages: [msg({ author: 'ai', text: 'Q?' }), msg({ author: 'user', text: 'A' })] })} active={false} variant="share" />);
    expect(screen.queryByTestId('thread-reply')).toBeNull();
    expect(screen.queryByTestId('thread-resolve')).toBeNull();
    expect(screen.getByText('A')).toBeTruthy(); // shows the whole thread
  });
});

describe('links in the writer\'s own words', () => {
  it('makes bare http(s) URLs clickable in a new tab and keeps everything else as typed', () => {
    const { container } = render(<p>{linkifyPlain('See https://example.org/a, and (http://example.org/b). **not bold** javascript:alert(1) x.https://no.example')}</p>);
    const links = [...container.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.org/a', 'http://example.org/b']);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(container.textContent).toBe('See https://example.org/a, and (http://example.org/b). **not bold** javascript:alert(1) x.https://no.example');
  });

  it('allows mailto in Markdown links from the model', () => {
    const { container } = render(<AiText text={'Write to [the editor](mailto:editor@example.org).'} />);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('mailto:editor@example.org');
  });
});
