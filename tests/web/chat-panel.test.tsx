// @vitest-environment jsdom
// OWNER: S11 side-chat. Client tests for the chat drawer: history, starters, streaming render,
// tool steps and sources, memory chip with undo, refusals, copy, pin to margin, clear, keep open.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AiStreamEvent } from '../../shared/ai';
import type { ChatMessage, Memory, Thought } from '../../shared/types';
import type { ToolApproval } from '../../shared/connectors';
import { STORAGE_PREFIX } from '../../shared/brand';
import { CHAT_QUOTE_EVENT } from '../../web/src/editor/events';

vi.mock('../../web/src/chat/noteContext', () => ({
  chatNoteContext: () => ({ noteText: 'Tides follow the Moon.\n\nThe sea is big.', title: 'Tides', near: 'Tides follow the Moon.', timeZone: 'UTC' }),
  pinTarget: () => ({ quote: 'Tides follow the Moon.', blockId: 'blk1', occurrence: 0, blockPos: 0 }),
}));

import { ChatPanel, toolLabel } from '../../web/src/chat/ChatPanel';
import { ChatButton } from '../../web/src/chat/ChatButton';
import { chatStore, resetChat, sendChat } from '../../web/src/chat/chatStore';
import { COWRITER_STARTER_POOL, pickStarters, STARTER_POOL } from '../../web/src/chat/starters';
import { noteSession, initialNoteSession } from '../../web/src/state/noteSession';

const NOTE = 'note-1234abcd';

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let routes: ((c: Call) => Response | Promise<Response> | undefined)[];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An SSE response whose frames are released one by one through `release()`. */
function gatedSse(events: AiStreamEvent[]) {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; } });
  const release = (n = 1) => {
    for (let k = 0; k < n && i < events.length; k++, i++) {
      ctrl.enqueue(enc.encode(`event: ${events[i].type}\ndata: ${JSON.stringify(events[i])}\n\n`));
    }
    if (i >= events.length) ctrl.close();
  };
  return { response: new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }), release };
}

const msg = (o: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'author' | 'text'>): ChatMessage => ({
  noteId: NOTE, svg: null, sources: [], toolResults: [], createdAt: 1, ...o,
});

beforeEach(() => {
  calls = [];
  routes = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { method: init.method ?? 'GET', url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    for (const r of routes) {
      const res = await r(c);
      if (res) return res;
    }
    return json(404, { error: 'not_found', message: 'nope' });
  }));
  localStorage.clear();
  resetChat();
  noteSession.set({ ...initialNoteSession, noteId: NOTE });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const history = (messages: ChatMessage[]) => (c: Call) =>
  c.method === 'GET' && c.url === `/api/notes/${NOTE}/chat` ? json(200, { messages }) : undefined;

describe('ChatPanel', () => {
  it('loads the history; an empty chat shows three starter prompts', async () => {
    routes.push(history([]));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    expect(screen.getByTestId('chat-panel')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));
    expect(screen.queryAllByTestId('chat-message')).toHaveLength(0);
  });

  it('keeps earlier messages (reload shows the history)', async () => {
    routes.push(history([msg({ id: 'm1', author: 'user', text: 'Is this right?' }), msg({ id: 'm2', author: 'ai', text: 'Mostly. Check the date.' })]));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-message')).toHaveLength(2));
    expect(screen.getByText('Is this right?')).toBeTruthy();
    expect(screen.getByText(/Check the date/)).toBeTruthy();
    expect(screen.queryAllByTestId('chat-starter')).toHaveLength(0);
  });

  it('streams an answer in: tool steps and sources first, words as they arrive, then the saved message', async () => {
    routes.push(history([]));
    const final = msg({
      id: 'ai-1', author: 'ai', text: 'Partly true [1]. What changed?',
      sources: [{ n: 1, url: 'https://example.org/tides', title: 'Tides explained' }],
      toolResults: [
        { tool: 'note_excerpts', input: 'q', output: 'head\n\n[…]\n\nchunk a\n\n[…]\n\nchunk b', at: 1 },
        { tool: 'web_search', input: 'q', output: '[1] Tides explained — https://example.org/tides', at: 1 },
      ],
    });
    const sse = gatedSse([
      { type: 'start', requestId: 'x', messageId: 'ai-1' },
      { type: 'tool', result: final.toolResults[0] },
      { type: 'tool', result: final.toolResults[1] },
      { type: 'sources', sources: final.sources },
      { type: 'delta', text: 'Partly true ' },
      { type: 'delta', text: '[1]. What changed?' },
      { type: 'done', message: final },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat` ? sse.response : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));

    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'Is the tide claim right?' } });
    fireEvent.keyDown(screen.getByTestId('chat-input'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('chat-stop')).toBeTruthy());
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('');
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ text: 'Is the tide claim right?', noteText: expect.stringContaining('Tides follow the Moon.'), near: 'Tides follow the Moon.', title: 'Tides' });

    await act(async () => { sse.release(4); });
    await waitFor(() => expect(screen.getByText('Looked at 3 parts of this note')).toBeTruthy());
    expect(screen.getByText('Searched the web')).toBeTruthy();
    expect(screen.getByText('Thinking…')).toBeTruthy();

    await act(async () => { sse.release(1); });
    const live = await waitFor(() => {
      const el = document.querySelector('[data-streaming="true"]') as HTMLElement;
      expect(el.textContent).toContain('Partly true');
      return el;
    });
    expect(live.textContent).not.toContain('What changed');

    await act(async () => { sse.release(2); });
    await waitFor(() => expect(document.querySelector('[data-streaming="true"]')).toBeNull());
    const msgs = screen.getAllByTestId('chat-message');
    expect(msgs).toHaveLength(2);
    expect(msgs[1].textContent).toContain('What changed?');
    expect(within(msgs[1]).getByRole('link', { name: 'Tides explained' }).getAttribute('href')).toBe('https://example.org/tides');
    expect(chatStore.get().messages.map((m) => m.id)).toEqual([post.body && (post.body as { id: string }).id, 'ai-1']);
  });

  it('shows "Saved to About you · Undo" and undo deletes the memory', async () => {
    routes.push(history([]));
    const memory: Memory = { id: 'mem-1', text: 'I teach 9th grade', source: 'chat', createdAt: 1, updatedAt: 1 };
    const sse = gatedSse([
      { type: 'start', requestId: 'x', messageId: 'ai-2' },
      { type: 'delta', text: 'Noted.' },
      { type: 'memory', memory },
      { type: 'done', message: msg({ id: 'ai-2', author: 'ai', text: 'Noted.' }) },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url.endsWith('/chat') ? sse.response : undefined));
    routes.push((c) => (c.method === 'DELETE' && c.url === '/api/memory/mem-1' ? json(200, { ok: true }) : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'Remember that I teach 9th grade' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    await act(async () => { sse.release(4); });
    const chip = await screen.findByTestId('chat-memory');
    expect(chip.textContent).toContain('Saved to About you');
    fireEvent.click(screen.getByTestId('chat-memory-undo'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/memory/mem-1')).toBe(true));
    expect(screen.getByTestId('chat-memory').textContent).toContain('Removed');
  });

  it('a refused message (limit) shows a calm notice and gives the text back', async () => {
    routes.push(history([]));
    routes.push((c) => (c.method === 'POST' && c.url.endsWith('/chat')
      ? json(429, { error: 'limit', message: "You have used this month's AI responses." })
      : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'One more question' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(screen.getByTestId('chat-notice').textContent).toContain("this month's AI responses"));
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('One more question');
    expect(screen.queryAllByTestId('chat-message')).toHaveLength(0);
  });

  it('an error mid-stream keeps the question and says so', async () => {
    routes.push(history([]));
    const sse = gatedSse([
      { type: 'start', requestId: 'x', messageId: 'ai-3' },
      { type: 'delta', text: 'Half' },
      { type: 'error', error: { error: 'model_error', message: 'The model had trouble answering.' } },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url.endsWith('/chat') ? sse.response : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));
    fireEvent.click(screen.getAllByTestId('chat-starter')[0]);
    await act(async () => { sse.release(3); });
    await waitFor(() => expect(screen.getByTestId('chat-notice').textContent).toContain('trouble'));
    expect(screen.getAllByTestId('chat-message')).toHaveLength(1);
    // No detail from the server: no Details link.
    expect(screen.queryByTestId('chat-error-details-link')).toBeNull();
  });

  it('a model failure shows the friendly line with a Details popover', async () => {
    routes.push(history([]));
    const sse = gatedSse([
      { type: 'start', requestId: 'x', messageId: 'ai-4' },
      {
        type: 'error',
        error: {
          error: 'model_error', message: 'The model had trouble answering. Try again in a moment.',
          errorDetail: { engine: 'OpenAI-compatible', model: 'gpt-x', status: 401, code: 'auth', message: 'The AI service rejected the API key.', hint: 'Check the API key in Settings › AI.' },
        },
      },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url.endsWith('/chat') ? sse.response : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-starter')).toHaveLength(3));
    fireEvent.click(screen.getAllByTestId('chat-starter')[0]);
    await act(async () => { sse.release(2); });
    await waitFor(() => expect(screen.getByTestId('chat-notice').textContent).toContain('The model had trouble answering.'));
    fireEvent.click(screen.getByTestId('chat-error-details-link'));
    const pop = screen.getByTestId('chat-error-details');
    expect(within(pop).getByTestId('chat-error-details-status').textContent).toBe('401');
    expect(within(pop).getByTestId('chat-error-details-engine').textContent).toBe('OpenAI-compatible · gpt-x');
    expect(within(pop).getByTestId('chat-error-details-hint').textContent).toContain('Check the API key');
    // Another notice (here: a stop) takes the Details link away with the old line.
    act(() => { chatStore.patch({ notice: 'Stopped.' }); });
    expect(screen.queryByTestId('chat-error-details-link')).toBeNull();
  });

  it('copy and pin to margin', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    routes.push(history([msg({ id: 'u1', author: 'user', text: 'q' }), msg({ id: 'ai-9', author: 'ai', text: 'Ask what pulls the water.' })]));
    const thought: Thought = {
      id: 'th-1', noteId: NOTE, kind: 'remark', status: 'open', pinned: true, origin: 'ask', quote: 'Tides follow the Moon.',
      blockId: 'blk1', occurrence: 0, personaId: null, personaVersionId: null, createdAt: 5, updatedAt: 5,
      messages: [{ id: 'tm', thoughtId: 'th-1', author: 'ai', text: 'Ask what pulls the water.', svg: null, sources: [], createdAt: 5 }],
    };
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat/ai-9/pin` ? json(201, { thought }) : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-message')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('chat-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Ask what pulls the water.'));
    expect(await screen.findByText('Copied')).toBeTruthy();
    fireEvent.click(screen.getByTestId('chat-pin'));
    await waitFor(() => expect(noteSession.get().thoughts.map((t) => t.id)).toEqual(['th-1']));
    expect(calls.find((c) => c.url.endsWith('/pin'))!.body).toEqual({ quote: 'Tides follow the Moon.', blockId: 'blk1', occurrence: 0 });
    expect(await screen.findByText('Pinned in the margin')).toBeTruthy();
  });

  it('a turn paused on an approval shows the card but nothing to copy or pin', async () => {
    const approval: ToolApproval = {
      callId: 'call-1', connectionId: 'conn-1', connectorId: 'fake-notes', connectorName: 'Field Notes',
      toolName: 'create_page', effect: 'write', reviewed: true, argsJson: '{"title":"Draft"}', argsHash: 'a'.repeat(64),
      status: 'pending', createdAt: 1, expiresAt: Date.now() + 60_000,
    };
    routes.push(history([msg({ id: 'u1', author: 'user', text: 'make a page' }), msg({ id: 'ai-1', author: 'ai', text: '', approvals: [approval] })]));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('approval-card')).toBeTruthy());
    expect(screen.queryByTestId('chat-copy')).toBeNull();
    expect(screen.queryByTestId('chat-pin')).toBeNull();
  });

  it('clear asks once, then deletes the history', async () => {
    routes.push(history([msg({ id: 'u1', author: 'user', text: 'q' }), msg({ id: 'a1', author: 'ai', text: 'a' })]));
    routes.push((c) => (c.method === 'DELETE' && c.url === `/api/notes/${NOTE}/chat` ? json(200, { ok: true }) : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('chat-message')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('chat-clear'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByTestId('chat-clear-confirm'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(screen.queryAllByTestId('chat-message')).toHaveLength(0);
  });

  it('"Take to chat" from the editor quotes the passage in the input', async () => {
    routes.push(history([]));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(CHAT_QUOTE_EVENT, { detail: { quote: 'Tides follow the Moon.' } }));
    });
    expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('> Tides follow the Moon.\n\n');
  });

  it('Escape and the close button close the drawer', async () => {
    routes.push(history([]));
    const onClose = vi.fn();
    render(<ChatPanel noteId={NOTE} onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId('chat-input'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('chat-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ChatButton and keep open', () => {
  it('toggles the drawer', () => {
    render(<ChatButton />);
    const b = screen.getByTestId('chat-button');
    expect(b.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(b);
    expect(noteSession.get().chatOpen).toBe(true);
    expect(b.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(b);
    expect(noteSession.get().chatOpen).toBe(false);
  });

  it('"Keep open" is remembered on this device and reopens the drawer on the next note', async () => {
    routes.push(history([]));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId('chat-keep-open'));
    expect(localStorage.getItem(`${STORAGE_PREFIX}:chat:pinned`)).toBe('1');
    cleanup();
    noteSession.set({ ...initialNoteSession, noteId: 'note-other-1' });
    render(<ChatButton />);
    expect(noteSession.get().chatOpen).toBe(true);
  });
});

describe('helpers', () => {
  it('starters: three distinct prompts from the pool, stable per note', () => {
    const a = pickStarters('note-a');
    expect(a).toHaveLength(3);
    expect(new Set(a).size).toBe(3);
    expect(a.every((s) => STARTER_POOL.includes(s))).toBe(true);
    expect(pickStarters('note-a')).toEqual(a);
    expect(STARTER_POOL.some((s) => /write (it|this|my)/i.test(s))).toBe(false);
  });

  it('starters: a Co-writer note gets writing starters', () => {
    const c = pickStarters('note-a', 0, 3, true);
    expect(c).toHaveLength(3);
    expect(c.every((s) => COWRITER_STARTER_POOL.includes(s))).toBe(true);
    expect(c.every((s) => /draft|rewrite|expand|write|tighten/i.test(s))).toBe(true);
  });

  it('tool labels', () => {
    expect(toolLabel({ tool: 'web_search', input: '', output: 'No results.', at: 0 })).toMatch(/nothing useful/);
    expect(toolLabel({ tool: 'workspace_search', input: '', output: '[note: A]\nx\n\n[note: B]\ny', at: 0 })).toBe('Searched your other notes (2 found)');
    expect(toolLabel({ tool: 'memory_write', input: '', output: '', at: 0 })).toBe('Saved to About you');
  });

  it('sendChat does nothing without a note or while an answer streams', async () => {
    resetChat();
    expect(await sendChat('hi')).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
