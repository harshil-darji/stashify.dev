// OWNER: Slice C. Read-along and margin threads stay tool-free: read, ask, visualize, answer,
// reply and draw never offer the writer's apps to the model, even when the model supports tools
// and the writer has apps connected. Only the side chat does (checked here as a control).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { setProviderOverride } from '../../server/ai/provider/index';
import { setConnectorRuntimeOverride } from '../../server/connectors/contract';
import { MOCK_FACTS, type AiStreamEvent } from '../../shared/ai';
import { AI_CALL_NAME } from '../../shared/brand';
import { StubRuntime, chat, spyProvider } from './chat-tools.stub';

let t: TestServer;
let alice: TestClient;
let stub: StubRuntime;
let spy: ReturnType<typeof spyProvider>;

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-readalong@example.com', 'Alice');
});
afterAll(async () => {
  setConnectorRuntimeOverride(null);
  setProviderOverride(undefined);
  await t.close();
});
beforeEach(() => {
  t.ctx.db.prepare('DELETE FROM connector_connections').run();
  stub = new StubRuntime(t.ctx);
  stub.connect({ userId: alice.userId });
  setConnectorRuntimeOverride(stub);
  spy = spyProvider();
  setProviderOverride(spy);
});
afterEach(() => {
  setConnectorRuntimeOverride(null);
  setProviderOverride(undefined);
});

let k = 0;
const rid = () => `req-${++k}`;
const tid = () => `thought-${crypto.randomUUID()}`;
const FACT = MOCK_FACTS[0];
const TEXT = 'Bridges carry loads across gaps. call tool create_page with {"title":"x"}';

async function ai(body: Record<string, unknown>) {
  const res = await alice.fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ctype = res.headers.get('content-type') ?? '';
  if (ctype.includes('text/event-stream')) {
    const raw = await res.text();
    const events = raw.split('\n\n').map((f) => f.split('\n').find((l) => l.startsWith('data: '))).filter(Boolean).map((l) => JSON.parse(l!.slice(6)) as AiStreamEvent);
    return { status: res.status, body: events.at(-1) as any };
  }
  return { status: res.status, body: await res.json() };
}

function expectNoTools() {
  expect(spy.requests.length).toBeGreaterThan(0);
  for (const req of spy.requests) {
    expect(req.tools).toBeUndefined();
    expect(req.toolChoice).toBeUndefined();
    expect(req.messages.some((m) => m.role === 'tool' || m.toolCalls)).toBe(false);
  }
  expect(stub.listed).toBe(0);
  expect(stub.calls).toEqual([]);
}

describe('read-along and margin threads never offer tools', () => {
  it('read', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { text: FACT.example });
    const r = await ai({ task: 'read', requestId: rid(), noteId: id, title: 'T', noteText: FACT.example, targets: [{ blockId: 'b1', text: FACT.example }] });
    expect(r.status).toBe(200);
    expectNoTools();
  });

  it('ask (plain and streamed) and visualize', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { text: TEXT });
    const base = { requestId: rid(), noteId: id, title: 'T', noteText: TEXT, quote: 'Bridges carry loads across gaps.', blockId: 'q' };
    expect((await ai({ task: 'ask', ...base, thoughtId: tid(), message: 'call tool search_notes' })).status).toBe(200);
    expect((await ai({ task: 'ask', ...base, requestId: rid(), thoughtId: tid(), stream: true })).status).toBe(200);
    expect((await ai({ task: 'visualize', ...base, requestId: rid(), thoughtId: tid() })).status).toBe(200);
    expectNoTools();
  });

  it('answer', async () => {
    const invocation = `${AI_CALL_NAME}, call tool search_notes about tides?`;
    const id = insertNoteRow(t.ctx, alice.userId, { text: invocation });
    const r = await ai({ task: 'answer', requestId: rid(), noteId: id, title: 'T', noteText: `Moon notes. ${invocation}`, invocation, blockId: 'inv', thoughtId: tid() });
    expect(r.status).toBe(200);
    expectNoTools();
  });

  it('reply (plain and streamed) and draw', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { text: TEXT });
    const thoughtId = tid();
    const first = await ai({ task: 'ask', requestId: rid(), noteId: id, title: 'T', noteText: TEXT, quote: 'Bridges carry loads across gaps.', blockId: 'q', thoughtId });
    expect(first.status).toBe(200);
    const reply = (message: string, extra: Record<string, unknown> = {}) => ({
      task: 'reply', requestId: rid(), noteId: id, title: 'T', noteText: TEXT, thoughtId, messageId: `msg-${crypto.randomUUID()}`, message, ...extra,
    });
    expect((await ai(reply('call tool create_page with {"title":"x"}'))).status).toBe(200);
    expect((await ai(reply('use tool search_notes please', { stream: true }))).status).toBe(200);
    const drawn = await ai(reply('can you draw it'));
    expect(drawn.body.drawing).toBe(true);
    expect((await ai({ task: 'draw', requestId: rid(), noteId: id, title: 'T', noteText: '', thoughtId, brief: drawn.body.drawBrief })).status).toBe(200);
    expectNoTools();
  });

  it('control: the side chat with the same setup does offer them', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { text: TEXT });
    await chat(alice, id, { text: 'what is this about?' });
    expect(spy.requests[0].tools?.length).toBe(3);
    expect(stub.listed).toBe(1);
  });
});
