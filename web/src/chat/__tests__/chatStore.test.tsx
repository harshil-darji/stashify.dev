// @vitest-environment jsdom
// OWNER: Slice E (chat approval card). Approvals in the chat store: they attach to the streaming
// message, and a decision resumes SSE onto the same message id.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '../../../../shared/types';
import { approval, gatedSse, json, msg, NOTE, stubFetch, type Call, type Route } from './sseHelpers';

vi.mock('../noteContext', () => ({
  chatNoteContext: () => ({ noteText: 'Tides.', title: 'Tides', near: 'Tides.', timeZone: 'UTC' }),
  pinTarget: () => null,
}));

import { chatStore, decideApproval, loadChat, resetChat, sendChat, stopChat } from '../chatStore';
import { toolLabel } from '../ChatPanel';

let calls: Call[];
let routes: Route[];

const historyRoute = (messages: ReturnType<typeof msg>[]): Route => (c) =>
  c.method === 'GET' && c.url === `/api/notes/${NOTE}/chat` ? json(200, { messages }) : undefined;

/** Let the SSE reader drain what was released. */
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  ({ calls, routes } = stubFetch());
  resetChat();
});
afterEach(() => {
  stopChat();
  vi.unstubAllGlobals();
});

describe('chatStore approvals', () => {
  it('attaches approval events to the streaming message, then keeps them on the saved message', async () => {
    routes.push(historyRoute([]));
    await loadChat(NOTE);
    const a = approval();
    const sse = gatedSse([
      { type: 'start', requestId: 'r', messageId: 'ai-1' },
      { type: 'approval', approval: a },
      { type: 'done', message: msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] }) },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat` ? sse.response : undefined));
    const p = sendChat('call tool create_page with {"title":"Draft"}');
    sse.release(2);
    await flush();
    await flush();
    expect(chatStore.get().streaming?.approvals).toEqual([a]);
    sse.release(1);
    const final = await p;
    expect(final?.approvals).toEqual([a]);
    expect(chatStore.get().streaming).toBeNull();
    expect(chatStore.get().messages.at(-1)!.approvals![0].status).toBe('pending');
  });

  it('re-targets the resumed SSE onto the same message: text stays, deltas append, done replaces', async () => {
    const a = approval();
    routes.push(historyRoute([
      msg({ id: 'u1', author: 'user', text: 'q' }),
      msg({ id: 'ai-1', author: 'ai', text: 'Let me make that page.', approvals: [a] }),
    ]));
    await loadChat(NOTE);
    const final = msg({ id: 'ai-1', author: 'ai', text: 'Let me make that page. Done: Created page Draft', approvals: [{ ...a, status: 'done' }] });
    const sse = gatedSse([
      { type: 'start', requestId: 'r', messageId: 'ai-1' },
      { type: 'delta', text: ' Done: ' },
      { type: 'delta', text: 'Created page Draft' },
      { type: 'done', message: final },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat/tool-calls/call-1` ? sse.response : undefined));

    const p = decideApproval(NOTE, a, 'approve');
    expect(chatStore.get().resumingId).toBe('ai-1');
    expect(chatStore.get().deciding).toBe('call-1');
    sse.release(2);
    await flush();
    await flush();
    let s = chatStore.get();
    expect(s.messages.map((m) => m.id)).toEqual(['u1', 'ai-1']);
    expect(s.messages[1].text).toBe('Let me make that page. Done: ');
    expect(s.messages[1].approvals![0].status).toBe('approved');
    expect(s.deciding).toBeNull();
    expect(s.streaming).toBeNull();

    sse.release(2);
    expect(await p).toEqual(final);
    s = chatStore.get();
    expect(s.messages).toEqual([s.messages[0], final]);
    expect(s.resumingId).toBeNull();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'approve', argsHash: a.argsHash });
  });

  it('renames the message when the server resumes under another id', async () => {
    const a = approval();
    routes.push(historyRoute([msg({ id: 'ai-1', author: 'ai', text: 'Hm.', approvals: [a] })]));
    await loadChat(NOTE);
    const sse = gatedSse([
      { type: 'start', requestId: 'r', messageId: 'ai-2' },
      { type: 'delta', text: ' ok' },
      { type: 'done', message: msg({ id: 'ai-2', author: 'ai', text: 'Hm. ok', approvals: [{ ...a, status: 'denied' }] }) },
    ]);
    routes.push((c) => (c.method === 'POST' ? sse.response : undefined));
    const p = decideApproval(NOTE, a, 'deny');
    sse.release(3);
    await p;
    expect(chatStore.get().messages.map((m) => [m.id, m.text])).toEqual([['ai-2', 'Hm. ok']]);
  });

  it('410 expired: a calm notice, nothing runs, and the chat reloads', async () => {
    const a = approval();
    routes.push(historyRoute([msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] })]));
    await loadChat(NOTE);
    routes.unshift((c) => (c.method === 'POST' ? json(410, { error: 'approval_expired', message: 'gone' }) : undefined));
    routes.unshift((c) => (c.method === 'GET' && calls.filter((x) => x.method === 'GET').length > 1
      ? json(200, { messages: [msg({ id: 'ai-1', author: 'ai', text: '', approvals: [{ ...a, status: 'expired' }] })] })
      : undefined));
    await decideApproval(NOTE, a, 'approve');
    const s = chatStore.get();
    expect(s.notice).toBe('That request expired, so nothing ran. Ask again if you still want it.');
    expect(s.resumingId).toBeNull();
    expect(s.messages[0].approvals![0].status).toBe('expired');
  });

  it('409 args_changed says nothing ran', async () => {
    const a = approval();
    routes.push(historyRoute([msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] })]));
    await loadChat(NOTE);
    routes.unshift((c) => (c.method === 'POST' ? json(409, { error: 'args_changed', message: 'x' }) : undefined));
    await decideApproval(NOTE, a, 'approve');
    expect(chatStore.get().notice).toContain('changed before it ran, so nothing happened');
  });

  it('a new message expires calls still waiting for an answer, and you cannot send while resuming', async () => {
    const a = approval();
    routes.push(historyRoute([msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] })]));
    await loadChat(NOTE);
    const sse = gatedSse([
      { type: 'start', requestId: 'r', messageId: 'ai-3' },
      { type: 'done', message: msg({ id: 'ai-3', author: 'ai', text: 'Sure.' }) },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat` ? sse.response : undefined));
    const p = sendChat('never mind');
    expect(chatStore.get().messages[0].approvals![0].status).toBe('expired');
    sse.release(2);
    await p;

    const b = approval({ callId: 'call-2' });
    chatStore.set((s) => ({ ...s, messages: [...s.messages, msg({ id: 'ai-4', author: 'ai', text: '', approvals: [b] })] }));
    const gate = gatedSse([{ type: 'start', requestId: 'r', messageId: 'ai-4' }]);
    routes.unshift((c) => (c.url.endsWith('/tool-calls/call-2') ? gate.response : undefined));
    const d = decideApproval(NOTE, b, 'approve');
    expect(await sendChat('another')).toBeNull();
    expect(await decideApproval(NOTE, b, 'deny')).toBeNull();
    gate.release(1);
    await d;
  });

  it('labels connector steps, with declined when refused', () => {
    const base: ToolResult = {
      tool: 'connector', input: '{}', output: '', at: 1,
      connector: { connectorId: 'fake-notes', connectionId: 'c', name: 'Fake Notes', toolName: 'search_notes', effect: 'read', reviewed: true, callId: 'x', status: 'ok' },
    };
    expect(toolLabel(base)).toBe('Fake Notes · search_notes');
    expect(toolLabel({ ...base, connector: { ...base.connector!, status: 'denied' } })).toBe('Fake Notes · search_notes · declined');
    expect(toolLabel({ ...base, connector: { ...base.connector!, status: 'error' } })).toBe('Fake Notes · search_notes · failed');
  });
});
