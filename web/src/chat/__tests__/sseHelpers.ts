// OWNER: Slice E (chat approval card). Fetch and SSE fakes shared by the chat tests here.
import { vi } from 'vitest';
import type { AiStreamEvent } from '../../../../shared/ai';
import type { ChatMessage } from '../../../../shared/types';
import type { ToolApproval } from '../../../../shared/connectors';

export interface Call { method: string; url: string; body: unknown }
export type Route = (c: Call) => Response | Promise<Response> | undefined;

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Stub global fetch: routes are tried in order; anything else is a 404. */
export function stubFetch(): { calls: Call[]; routes: Route[] } {
  const calls: Call[] = [];
  const routes: Route[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { method: init.method ?? 'GET', url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    for (const r of routes) {
      const res = await r(c);
      if (res) return res;
    }
    return json(404, { error: 'not_found', message: 'nope' });
  }));
  return { calls, routes };
}

/** An SSE response whose frames are released one by one through `release()`. */
export function gatedSse(events: AiStreamEvent[]) {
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

export const NOTE = 'note-1234abcd';

export const msg = (o: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'author' | 'text'>): ChatMessage => ({
  noteId: NOTE, svg: null, sources: [], toolResults: [], createdAt: 1, ...o,
});

export function approval(o: Partial<ToolApproval> = {}): ToolApproval {
  return {
    callId: 'call-1',
    connectionId: 'conn-1',
    connectorId: 'fake-notes',
    connectorName: 'Fake Notes',
    toolName: 'create_page',
    effect: 'write',
    reviewed: true,
    argsJson: '{"title":"Draft"}',
    argsHash: 'a'.repeat(64),
    status: 'pending',
    createdAt: 1,
    expiresAt: Date.now() + 15 * 60_000,
    ...o,
  };
}
