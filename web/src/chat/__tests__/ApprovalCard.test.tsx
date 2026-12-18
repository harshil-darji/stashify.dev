// @vitest-environment jsdom
// OWNER: Slice E (chat approval card). The card itself, and allowing or refusing from the chat.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ApprovalCard, ARGS_PREVIEW_LINES } from '../ApprovalCard';
import { approval, gatedSse, json, msg, NOTE, stubFetch, type Call, type Route } from './sseHelpers';

vi.mock('../noteContext', () => ({
  chatNoteContext: () => ({ noteText: 'Tides.', title: 'Tides', near: 'Tides.', timeZone: 'UTC' }),
  pinTarget: () => null,
}));

import { ChatPanel } from '../ChatPanel';
import { chatStore, resetChat } from '../chatStore';
import { noteSession, initialNoteSession } from '../../state/noteSession';

let calls: Call[];
let routes: Route[];

beforeEach(() => {
  ({ calls, routes } = stubFetch());
  localStorage.clear();
  resetChat();
  noteSession.set({ ...initialNoteSession, noteId: NOTE });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ApprovalCard', () => {
  it('shows the app, the tool and the exact arguments', () => {
    const a = approval({ argsJson: '{"tags":["a","b"],"title":"Draft"}' });
    render(<ApprovalCard approval={a} busy={false} onDecide={() => {}} />);
    const card = screen.getByTestId('approval-card');
    expect(card.textContent).toContain('Fake Notes wants to create_page');
    expect(screen.getByTestId('approval-effect').textContent).toBe('Makes changes');
    expect(screen.queryByTestId('approval-unreviewed')).toBeNull();
    expect(screen.getByTestId('approval-args').textContent).toBe('{\n  "tags": [\n    "a",\n    "b"\n  ],\n  "title": "Draft"\n}');
    expect(screen.getByTestId('approval-allow').textContent).toBe('Allow once');
    expect(screen.getByTestId('approval-deny').textContent).toBe("Don't allow");
  });

  it('marks unreviewed apps and deletes', () => {
    render(<ApprovalCard approval={approval({ reviewed: false, effect: 'destructive' })} busy={false} onDecide={() => {}} />);
    expect(screen.getByTestId('approval-unreviewed').textContent).toBe('Unreviewed app');
    expect(screen.getByTestId('approval-effect').textContent).toBe('Deletes');
  });

  it('collapses long arguments after 12 lines', () => {
    const obj = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]));
    render(<ApprovalCard approval={approval({ argsJson: JSON.stringify(obj) })} busy={false} onDecide={() => {}} />);
    const pre = screen.getByTestId('approval-args');
    expect(pre.textContent!.split('\n')).toHaveLength(ARGS_PREVIEW_LINES + 1);
    expect(pre.textContent).not.toContain('"k19"');
    fireEvent.click(screen.getByTestId('approval-show-all'));
    expect(pre.textContent).toContain('"k19": 19');
  });

  it('calls back with the decision and disables while busy', () => {
    const onDecide = vi.fn();
    const { rerender } = render(<ApprovalCard approval={approval()} busy={false} onDecide={onDecide} />);
    fireEvent.click(screen.getByTestId('approval-deny'));
    expect(onDecide).toHaveBeenCalledWith('deny');
    rerender(<ApprovalCard approval={approval()} busy onDecide={onDecide} />);
    expect((screen.getByTestId('approval-allow') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('approval-deny') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows resolved states instead of buttons', () => {
    const cases: [Parameters<typeof approval>[0], string][] = [
      [{ status: 'done' }, 'Allowed'],
      [{ status: 'approved' }, 'Allowed'],
      [{ status: 'denied' }, 'Not allowed'],
      [{ status: 'expired' }, 'Expired'],
      [{ status: 'error' }, 'Failed'],
      [{ status: 'pending', expiresAt: 1000 }, 'Expired'],
    ];
    for (const [o, text] of cases) {
      render(<ApprovalCard approval={approval(o)} busy={false} onDecide={() => {}} now={5000} />);
      expect(screen.getByTestId('approval-status').textContent).toBe(text);
      expect(screen.queryByTestId('approval-allow')).toBeNull();
      cleanup();
    }
  });
});

describe('approving from the chat', () => {
  const history = (messages: ReturnType<typeof msg>[]): Route => (c) =>
    c.method === 'GET' && c.url === `/api/notes/${NOTE}/chat` ? json(200, { messages }) : undefined;

  it('Allow once posts the exact argsHash and the answer continues in the same message', async () => {
    const a = approval({ argsHash: 'f00d'.repeat(16) });
    routes.push(history([
      msg({ id: 'u1', author: 'user', text: 'call tool create_page with {"title":"Draft"}' }),
      msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] }),
    ]));
    const done = msg({
      id: 'ai-1', author: 'ai', text: 'From fake_notes__create_page: "Created page Draft"',
      approvals: [{ ...a, status: 'done' }],
      toolResults: [{
        tool: 'connector', input: '{"title":"Draft"}', output: 'Created page Draft', at: 2,
        connector: { connectorId: 'fake-notes', connectionId: 'conn-1', name: 'Fake Notes', toolName: 'create_page', effect: 'write', reviewed: true, callId: 'call-1', status: 'ok' },
      }],
    });
    const sse = gatedSse([
      { type: 'start', requestId: 'r', messageId: 'ai-1' },
      { type: 'tool', result: done.toolResults[0] },
      { type: 'delta', text: 'From fake_notes__create_page: ' },
      { type: 'done', message: done },
    ]);
    routes.push((c) => (c.method === 'POST' && c.url === `/api/notes/${NOTE}/chat/tool-calls/call-1` ? sse.response : undefined));

    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    const card = await screen.findByTestId('approval-card');
    expect(within(card).getByTestId('approval-args').textContent).toContain('"title": "Draft"');
    fireEvent.click(within(card).getByTestId('approval-allow'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'approve', argsHash: 'f00d'.repeat(16) });
    expect((screen.getByTestId('approval-allow') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('chat-stop')).toBeTruthy();

    await act(async () => { sse.release(3); });
    await waitFor(() => expect(screen.getByText('Fake Notes · create_page')).toBeTruthy());
    expect(screen.getByTestId('approval-status').textContent).toBe('Allowed');
    expect(document.querySelector('[data-streaming="true"]')).toBeTruthy();

    await act(async () => { sse.release(1); });
    await waitFor(() => expect(document.querySelector('[data-streaming="true"]')).toBeNull());
    expect(screen.getAllByTestId('chat-message')).toHaveLength(2);
    expect(chatStore.get().messages.map((m) => m.id)).toEqual(['u1', 'ai-1']);
    expect(screen.getAllByTestId('chat-message')[1].textContent).toContain('Created page Draft');
    expect(screen.getByTestId('chat-send')).toBeTruthy();
  });

  it("Don't allow posts deny; a 409 shows a calm notice and reloads the chat", async () => {
    const a = approval();
    routes.push(history([msg({ id: 'ai-1', author: 'ai', text: '', approvals: [a] })]));
    routes.push((c) => (c.method === 'POST' && c.url.endsWith('/tool-calls/call-1')
      ? json(409, { error: 'already_decided', message: 'x' })
      : undefined));
    render(<ChatPanel noteId={NOTE} onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId('approval-deny'));
    await waitFor(() => expect(screen.getByTestId('chat-notice').textContent).toBe('That request was already answered.'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'deny', argsHash: a.argsHash });
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });
});
