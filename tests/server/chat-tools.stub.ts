// OWNER: Slice C. A stub ConnectorRuntime for the side-chat tool tests (installed with
// setConnectorRuntimeOverride), plus helpers to drive the chat and approval endpoints.
// It mirrors the real runtime's contract: per-user connections, access 'off' / 'read' /
// 'write', reviewed vs custom servers, and a call-time re-check. Connections are also inserted
// as connector_connections rows, because chat_tool_calls references them.
import type { Ctx } from '../../server/lib/http';
import type { ChatToolBinding, ConnectorCallResult, ConnectorRuntime } from '../../server/connectors/contract';
import type { ConnectionAccess, ToolEffect } from '../../shared/connectors';
import type { AiStreamEvent, ChatRequest } from '../../shared/ai';
import type { ChatMessage } from '../../shared/types';
import type { TestClient } from '../helpers/server';
import type { AiProvider, CompletionRequest } from '../../server/ai/provider/types';
import { MockProvider } from '../../server/ai/provider/mock';

export interface StubTool {
  name: string;
  effect: ToolEffect;
  run(args: Record<string, unknown>): ConnectorCallResult;
}

export interface StubConnection {
  id: string;
  userId: string;
  connectorId: string;
  name: string;
  reviewed: boolean;
  access: ConnectionAccess;
  tools: StubTool[];
}

export interface StubCall { userId: string; connectionId: string; toolName: string; args: Record<string, unknown> }

export const fakeNotesTools = (): StubTool[] => [
  {
    name: 'search_notes', effect: 'read',
    run: (a) => ({ ok: true, text: `Found: Field notes about ${String(a.query ?? '')}`, sources: [{ url: 'https://fake.example/notes/1', title: 'Field notes' }] }),
  },
  { name: 'create_page', effect: 'write', run: (a) => ({ ok: true, text: `Created page ${String(a.title ?? '')}`, sources: [] }) },
  { name: 'delete_page', effect: 'destructive', run: (a) => ({ ok: true, text: `Deleted page ${String(a.id ?? '')}`, sources: [] }) },
];

export function exposedName(connectorId: string, tool: string): string {
  return `${connectorId.replace(/-/g, '_')}__${tool}`;
}

function allowed(c: StubConnection, effect: ToolEffect): boolean {
  return c.access === 'write' || (c.access === 'read' && effect === 'read');
}

export class StubRuntime implements ConnectorRuntime {
  readonly connections: StubConnection[] = [];
  readonly calls: StubCall[] = [];
  listed = 0;
  /** Make the next callTool throw (the loop must turn it into ok:false). */
  throwNext = false;

  constructor(private readonly ctx: Ctx) {}

  connect(o: { userId: string; connectorId?: string; name?: string; reviewed?: boolean; access?: ConnectionAccess; tools?: StubTool[] }): StubConnection {
    const c: StubConnection = {
      id: crypto.randomUUID(),
      userId: o.userId,
      connectorId: o.connectorId ?? 'fake-notes',
      name: o.name ?? 'Fake Notes',
      reviewed: o.reviewed ?? true,
      access: o.access ?? 'write',
      tools: o.tools ?? fakeNotesTools(),
    };
    const now = this.ctx.now();
    this.ctx.db.prepare(
      `INSERT INTO connector_connections (id, user_id, connector_id, status, auth_kind, access, created_at, updated_at)
       VALUES (?, ?, ?, 'connected', 'none', ?, ?, ?)`,
    ).run(c.id, c.userId, c.connectorId, c.access, now, now);
    this.connections.push(c);
    return c;
  }

  setAccess(c: StubConnection, access: ConnectionAccess): void {
    c.access = access;
    this.ctx.db.prepare('UPDATE connector_connections SET access = ? WHERE id = ?').run(access, c.id);
  }

  async toolsForUser(_ctx: Ctx, userId: string): Promise<ChatToolBinding[]> {
    this.listed++;
    const out: ChatToolBinding[] = [];
    for (const c of this.connections) {
      if (c.userId !== userId || c.access === 'off') continue;
      for (const t of c.tools) {
        if (!allowed(c, t.effect)) continue;
        const name = exposedName(c.connectorId, t.name);
        out.push({
          exposedName: name, connectionId: c.id, connectorId: c.connectorId, connectorName: c.name, toolName: t.name,
          effect: t.effect, reviewed: c.reviewed,
          spec: { name, description: `[${c.name}] ${t.name}`, parameters: { type: 'object', properties: {} } },
        });
      }
    }
    return out;
  }

  async callTool(_ctx: Ctx, userId: string, call: { connectionId: string; toolName: string }, args: Record<string, unknown>): Promise<ConnectorCallResult> {
    if (this.throwNext) { this.throwNext = false; throw new Error('boom'); }
    const c = this.connections.find((x) => x.id === call.connectionId && x.userId === userId);
    const t = c?.tools.find((x) => x.name === call.toolName);
    if (!c || !t || !allowed(c, t.effect)) return { ok: false, text: 'This app is no longer connected or allowed.', sources: [] };
    this.calls.push({ userId, connectionId: c.id, toolName: t.name, args });
    return t.run(args);
  }
}

/** The real mock (tool calling included), recording every request. */
export function spyProvider(opts: { tools?: boolean } = {}): AiProvider & { requests: CompletionRequest[] } {
  const m = new MockProvider();
  const requests: CompletionRequest[] = [];
  const p: AiProvider & { requests: CompletionRequest[] } = {
    name: 'mock', model: 'mock', vision: true, requests,
    complete: (req) => { requests.push(req); return m.complete(req); },
    stream: (req) => { requests.push(req); return m.stream(req); },
  };
  if (opts.tools !== false) (p as { tools?: boolean }).tools = true;
  return p;
}

export interface SseResult {
  status: number;
  events: AiStreamEvent[];
  json: any;
  text: string;
  done: ChatMessage | null;
}

async function readResult(res: Response): Promise<SseResult> {
  const ctype = res.headers.get('content-type') ?? '';
  if (!ctype.includes('text/event-stream')) return { status: res.status, events: [], json: await res.json(), text: '', done: null };
  const raw = await res.text();
  const events = raw
    .split('\n\n')
    .map((f) => f.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
    .filter(Boolean)
    .map((d) => JSON.parse(d) as AiStreamEvent);
  const text = events.filter((e): e is Extract<AiStreamEvent, { type: 'delta' }> => e.type === 'delta').map((e) => e.text).join('');
  const done = events.find((e): e is Extract<AiStreamEvent, { type: 'done' }> => e.type === 'done')?.message ?? null;
  return { status: res.status, events, json: null, text, done };
}

let n = 0;
export const msgId = () => `msg_${Date.now().toString(36)}_${++n}_tools`;

export async function chat(c: TestClient, noteId: string, body: Partial<ChatRequest> & { text: string }): Promise<SseResult> {
  const res = await c.fetch(`/api/notes/${noteId}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: msgId(), noteText: 'Notes about the sea.', title: 'Test note', ...body }),
  });
  return readResult(res);
}

export async function decide(c: TestClient, noteId: string, callId: string, decision: 'approve' | 'deny', argsHash: string): Promise<SseResult> {
  const res = await c.fetch(`/api/notes/${noteId}/chat/tool-calls/${callId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision, argsHash }),
  });
  return readResult(res);
}

export function eventsOf<T extends AiStreamEvent['type']>(r: SseResult, type: T): Extract<AiStreamEvent, { type: T }>[] {
  return r.events.filter((e): e is Extract<AiStreamEvent, { type: T }> => e.type === type);
}
