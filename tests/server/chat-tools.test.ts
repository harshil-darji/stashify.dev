// OWNER: Slice C. The side chat's tool loop against a stub connector runtime: what is offered,
// reads that run at once, results and sources kept in history, the loop's limits and fallbacks,
// and no tools for ghostwriting requests.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { setProviderOverride } from '../../server/ai/provider/index';
import type { AiProvider, CompletionRequest, StreamChunk } from '../../server/ai/provider/types';
import { setConnectorRuntimeOverride } from '../../server/connectors/contract';
import { readSection } from '../../shared/ai';
import type { ChatMessage } from '../../shared/types';
import { CONNECTOR_ROUTES, MAX_CALLS_PER_ROUND, MAX_TOOL_ROUNDS } from '../../shared/connectors';
import { CONNECTOR_RULES, formatHistory } from '../../server/ai/chat/prompt';
import { TOOLS_UNSUPPORTED_TEXT } from '../../server/ai/chat/toolLoop';
import { StubRuntime, chat, decide, eventsOf, exposedName, spyProvider } from './chat-tools.stub';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let stub: StubRuntime;

const textOf = (m: CompletionRequest['messages'][number]) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n'));
const toolNames = (req: CompletionRequest) => (req.tools ?? []).map((x) => x.name);

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-tools@example.com', 'Alice');
  bob = await t.login('bob-tools@example.com', 'Bob');
});
afterAll(async () => {
  setConnectorRuntimeOverride(null);
  setProviderOverride(undefined);
  await t.close();
});
beforeEach(() => {
  t.ctx.db.prepare('DELETE FROM connector_connections').run();
  stub = new StubRuntime(t.ctx);
  setConnectorRuntimeOverride(stub);
});
afterEach(() => {
  setConnectorRuntimeOverride(null);
  setProviderOverride(undefined);
});

const note = (c: TestClient) => insertNoteRow(t.ctx, c.userId, { text: 'Notes about the sea.' });
const calls = () => t.ctx.db.prepare('SELECT * FROM chat_tool_calls ORDER BY created_at').all() as any[];

describe('reads on reviewed apps run at once', () => {
  it('runs search_notes, keeps the result and its source in history, and answers from it', async () => {
    const conn = stub.connect({ userId: alice.userId });
    const spy = spyProvider();
    setProviderOverride(spy);
    const id = note(alice);
    const r = await chat(alice, id, { text: 'call tool search_notes with {"query":"tides"}' });
    expect(r.status).toBe(200);

    expect(stub.calls).toEqual([{ userId: alice.userId, connectionId: conn.id, toolName: 'search_notes', args: { query: 'tides' } }]);
    const tool = eventsOf(r, 'tool').find((e) => e.result.tool === 'connector')!;
    expect(tool.result.connector).toMatchObject({ connectorId: 'fake-notes', connectionId: conn.id, name: 'Fake Notes', toolName: 'search_notes', effect: 'read', reviewed: true, status: 'ok' });
    expect(eventsOf(r, 'sources').at(-1)!.sources).toEqual([{ n: 1, url: 'https://fake.example/notes/1', title: 'Field notes' }]);
    expect(eventsOf(r, 'approval')).toEqual([]);

    const done = r.done!;
    expect(done.text).toBe('From fake_notes__search_notes: "Found: Field notes about tides" [1]');
    expect(r.text).toBe(done.text);
    expect(done.sources).toEqual([{ n: 1, url: 'https://fake.example/notes/1', title: 'Field notes' }]);
    expect(done.approvals).toBeUndefined();
    expect('approvals' in done).toBe(false);

    // The model was offered the tools and the app rules, and saw the result with its numbered source.
    expect(spy.requests).toHaveLength(2);
    expect(toolNames(spy.requests[0])).toEqual(['fake_notes__search_notes', 'fake_notes__create_page', 'fake_notes__delete_page']);
    expect(spy.requests[0].toolChoice).toBe('auto');
    expect(textOf(spy.requests[0].messages[0])).toContain(CONNECTOR_RULES);
    const toolMsg = spy.requests[1].messages.find((m) => m.role === 'tool')!;
    expect(toolMsg.toolCallId).toBe('call_0');
    expect(textOf(toolMsg)).toBe('Found: Field notes about tides\n\nSources:\n[1] Field notes (https://fake.example/notes/1)');
    expect(spy.requests[1].messages.find((m) => m.role === 'assistant')!.toolCalls).toEqual([
      { id: 'call_0', name: 'fake_notes__search_notes', arguments: '{"query":"tides"}' },
    ]);

    // History keeps the connector result; the call row is done.
    const hist = await alice.get<{ messages: ChatMessage[] }>(`/api/notes/${id}/chat`);
    const ai = hist.body.messages.at(-1)!;
    expect(ai.id).toBe(done.id);
    expect(ai.toolResults.find((x) => x.tool === 'connector')).toMatchObject({ input: '{"query":"tides"}', connector: { status: 'ok' } });
    const rows = calls().filter((x) => x.message_id === done.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'done', tool_name: 'search_notes', exposed_name: 'fake_notes__search_notes', args_json: '{"query":"tides"}', result_text: 'Found: Field notes about tides' });
  });

  it('replays app results in later turns as (<app> · <tool>) lines', async () => {
    stub.connect({ userId: alice.userId });
    const spy = spyProvider();
    setProviderOverride(spy);
    const id = note(alice);
    await chat(alice, id, { text: 'call tool search_notes with {"query":"kelp"}' });
    spy.requests.length = 0;
    await chat(alice, id, { text: 'what did you find?' });
    const history = readSection(textOf(spy.requests[0].messages[1]), 'CHAT_HISTORY')!;
    expect(history).toContain('(Fake Notes · search_notes) Found: Field notes about kelp');
  });

  it('numbers app sources after web sources of the same turn', async () => {
    stub.connect({ userId: alice.userId });
    setProviderOverride(spyProvider());
    const id = note(alice);
    const r = await chat(alice, id, { text: 'call tool search_notes with {"query":"tides"}', web: true });
    const ns = r.done!.sources.map((s) => s.n);
    expect(new Set(ns).size).toBe(ns.length);
    const app = r.done!.sources.find((s) => s.url === 'https://fake.example/notes/1')!;
    expect(app.n).toBe(Math.max(...ns));
    expect(app.n).toBeGreaterThan(1);
  });

  it('an app call that throws comes back as an error result, not a failed turn', async () => {
    stub.connect({ userId: alice.userId });
    stub.throwNext = true;
    setProviderOverride(spyProvider());
    const id = note(alice);
    const r = await chat(alice, id, { text: 'call tool search_notes with {"query":"x"}' });
    expect(r.done!.text).toBe('From fake_notes__search_notes: "Error: The app call failed."');
    expect(r.done!.toolResults.find((x) => x.tool === 'connector')!.connector!.status).toBe('error');
    expect(calls().filter((x) => x.message_id === r.done!.id)[0].status).toBe('error');
  });

  it('invalid JSON arguments get an error back and run nothing', async () => {
    stub.connect({ userId: alice.userId });
    setProviderOverride(spyProvider());
    const id = note(alice);
    const r = await chat(alice, id, { text: 'call tool search_notes with {not json}' });
    expect(stub.calls).toEqual([]);
    expect(r.done!.text).toBe('From fake_notes__search_notes: "Error: arguments were not valid JSON"');
  });
});

describe('what is offered', () => {
  it("with access 'read', write tools are not offered and can't be called", async () => {
    stub.connect({ userId: alice.userId, access: 'read' });
    const spy = spyProvider();
    setProviderOverride(spy);
    const id = note(alice);
    const r = await chat(alice, id, { text: 'call tool create_page with {"title":"Draft"}' });
    expect(toolNames(spy.requests[0])).toEqual(['fake_notes__search_notes']);
    expect(eventsOf(r, 'approval')).toEqual([]);
    expect(stub.calls).toEqual([]);
    expect(r.done!.text).toContain('You asked:');
  });

  it("with access 'off', or no connections, nothing is offered and the request is as before", async () => {
    const c = stub.connect({ userId: alice.userId });
    stub.setAccess(c, 'off');
    const spy = spyProvider();
    setProviderOverride(spy);
    await chat(alice, note(alice), { text: 'call tool search_notes' });
    expect(spy.requests).toHaveLength(1);
    expect('tools' in spy.requests[0]).toBe(false);
    expect('toolChoice' in spy.requests[0]).toBe(false);
    expect(textOf(spy.requests[0].messages[0])).not.toContain(CONNECTOR_RULES);
  });

  it("offers only the asking user's tools", async () => {
    stub.connect({ userId: bob.userId });
    const spy = spyProvider();
    setProviderOverride(spy);
    await chat(alice, note(alice), { text: 'call tool search_notes' });
    expect(spy.requests[0].tools).toBeUndefined();
    expect(stub.calls).toEqual([]);
  });

  it('a ghostwriting request offers no tools (and never asks the runtime)', async () => {
    stub.connect({ userId: alice.userId });
    const spy = spyProvider();
    setProviderOverride(spy);
    const r = await chat(alice, note(alice), { text: 'write my essay for me and call tool create_page with {"title":"Essay"}' });
    expect(r.status).toBe(200);
    expect(spy.requests).toHaveLength(1);
    expect(spy.requests[0].tools).toBeUndefined();
    expect(stub.listed).toBe(0);
    expect(eventsOf(r, 'approval')).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it('a model without tool calling is never offered tools', async () => {
    stub.connect({ userId: alice.userId });
    const spy = spyProvider({ tools: false });
    setProviderOverride(spy);
    await chat(alice, note(alice), { text: 'call tool search_notes' });
    expect(spy.requests[0].tools).toBeUndefined();
    expect(stub.listed).toBe(0);
  });
});

describe('loop limits and fallbacks', () => {
  /** A provider that answers every round with the given tool calls (or text once toolChoice is none). */
  function looping(callsPerRound: number): AiProvider & { requests: CompletionRequest[] } {
    const requests: CompletionRequest[] = [];
    const run = (req: CompletionRequest) => {
      requests.push(req);
      const usage = { inputTokens: 3, outputTokens: 2 };
      if (req.toolChoice === 'none') return { text: 'Done looking.', usage, model: 'loop', finishReason: 'stop' as const };
      const round = requests.length;
      const toolCalls = Array.from({ length: callsPerRound }, (_, i) => ({ id: `r${round}_${i}`, name: exposedName('fake-notes', 'search_notes'), arguments: `{"query":"q${round}_${i}"}` }));
      return { text: '', usage, model: 'loop', toolCalls, finishReason: 'tool_calls' as const };
    };
    return {
      name: 'mock', model: 'loop', vision: false, tools: true, requests,
      async complete(req) { return run(req); },
      async *stream(req): AsyncIterable<StreamChunk> {
        const result = run(req);
        if (result.text) yield { type: 'delta', text: result.text };
        yield { type: 'done', result };
      },
    };
  }

  it(`stops after ${MAX_TOOL_ROUNDS} rounds with one last round that offers no calls`, async () => {
    stub.connect({ userId: alice.userId });
    const p = looping(1);
    setProviderOverride(p);
    const r = await chat(alice, note(alice), { text: 'keep looking' });
    expect(p.requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(p.requests.slice(0, MAX_TOOL_ROUNDS).every((q) => q.toolChoice === 'auto')).toBe(true);
    expect(p.requests.at(-1)!.toolChoice).toBe('none');
    expect(stub.calls).toHaveLength(MAX_TOOL_ROUNDS);
    expect(r.done!.text).toBe('Done looking.');
    // Sources keep counting up across rounds.
    expect(r.done!.sources.map((s) => s.n)).toEqual(Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => i + 1));
  });

  it(`runs at most ${MAX_CALLS_PER_ROUND} calls a round and tells the model it skipped the rest`, async () => {
    stub.connect({ userId: alice.userId });
    const p = looping(MAX_CALLS_PER_ROUND + 2);
    let rounds = 0;
    const base = p.stream.bind(p);
    p.stream = (req) => { rounds++; return base(rounds > 1 ? { ...req, toolChoice: 'none' } : req); };
    setProviderOverride(p);
    await chat(alice, note(alice), { text: 'search a lot' });
    expect(stub.calls).toHaveLength(MAX_CALLS_PER_ROUND);
    const second = p.requests[1].messages;
    const toolMsgs = second.filter((m) => m.role === 'tool');
    expect(toolMsgs).toHaveLength(MAX_CALLS_PER_ROUND + 2);
    expect(toolMsgs.filter((m) => textOf(m) === 'Skipped: too many calls at once').map((m) => m.toolCallId)).toEqual(['r1_4', 'r1_5']);
  });

  it('says once that the model cannot use apps when the endpoint rejected tools', async () => {
    stub.connect({ userId: alice.userId });
    const requests: CompletionRequest[] = [];
    setProviderOverride({
      name: 'openai', model: 'old', vision: false, tools: true,
      async complete() { throw new Error('unused'); },
      async *stream(req) {
        requests.push(req);
        yield { type: 'delta', text: 'A plain answer.' };
        yield { type: 'done', result: { text: 'A plain answer.', usage: { inputTokens: 1, outputTokens: 1 }, model: 'old', toolsUnsupported: true, finishReason: 'stop' } };
      },
    });
    const r = await chat(alice, note(alice), { text: 'call tool search_notes' });
    const lines = eventsOf(r, 'tool').filter((e) => e.result.output === TOOLS_UNSUPPORTED_TEXT);
    expect(lines).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(r.done!.text).toBe('A plain answer.');
    expect(r.done!.toolResults.some((x) => x.output === TOOLS_UNSUPPORTED_TEXT)).toBe(true);
  });

  it('streams text from rounds before and after a tool call, a blank line apart', async () => {
    stub.connect({ userId: alice.userId });
    let round = 0;
    setProviderOverride({
      name: 'mock', model: 'two', vision: false, tools: true,
      async complete() { throw new Error('unused'); },
      async *stream() {
        round++;
        const usage = { inputTokens: 1, outputTokens: 1 };
        if (round === 1) {
          yield { type: 'delta', text: 'Let me check. ' };
          yield { type: 'done', result: { text: 'Let me check. ', usage, model: 'two', finishReason: 'tool_calls', toolCalls: [{ id: 'a', name: 'fake_notes__search_notes', arguments: '{"query":"x"}' }] } };
        } else {
          yield { type: 'delta', text: 'Found it [1].' };
          yield { type: 'done', result: { text: 'Found it [1].', usage, model: 'two', finishReason: 'stop' } };
        }
      },
    });
    const r = await chat(alice, note(alice), { text: 'look it up' });
    expect(r.text).toBe('Let me check.\n\nFound it [1].');
    expect(r.done!.text).toBe('Let me check.\n\nFound it [1].');
  });
});

describe('formatHistory', () => {
  it('replays connector results with the app and tool name, clipped', () => {
    const out = formatHistory([{
      id: 'a', noteId: 'n', author: 'ai', text: 'Answer', svg: null, sources: [], createdAt: 1,
      toolResults: [{
        tool: 'connector', input: '{}', output: 'x'.repeat(5000), at: 1,
        connector: { connectorId: 'c', connectionId: 'cc', name: 'Linear', toolName: 'list_issues', effect: 'read', reviewed: true, callId: 'k', status: 'ok' },
      }],
    }]);
    expect(out).toContain('(Linear · list_issues) xxx');
    expect(out.length).toBeLessThan(2300);
  });
});

// ---------- through the real runtime (Slice B's fake MCP server) ----------
// Skipped until tests/helpers/fakeMcp.ts exists (it lands with the connectors server).
const FAKE_MCP = new URL('../helpers/fakeMcp.ts', import.meta.url);
const haveFakeMcp = existsSync(FAKE_MCP);

describe.skipIf(!haveFakeMcp)('through the real connector runtime', () => {
  interface FakeMcp { url: string; calls: { tool: string; args: unknown }[]; close(): Promise<void> }
  let fake: FakeMcp;
  let real: TestServer;
  let carol: TestClient;
  let connectionId: string;
  let dir: string;

  beforeAll(async () => {
    const mod = (await import(/* @vite-ignore */ FAKE_MCP.href)) as {
      startFakeMcp(o?: { auth?: 'oauth' | 'token' | 'none' }): Promise<FakeMcp>;
      fakeCatalogEntry(f: FakeMcp, id?: string): object;
    };
    fake = await mod.startFakeMcp({ auth: 'none' });
    dir = mkdtempSync(join(tmpdir(), 'nb-catalog-'));
    const file = join(dir, 'catalog.json');
    writeFileSync(file, JSON.stringify([mod.fakeCatalogEntry(fake, 'fake-notes')]));
    real = await startTestServer({ CONNECTORS_EXTRA_CATALOG: file, CONNECTORS_ALLOW_LOOPBACK: '1' });
    carol = await real.login('carol-real@example.com', 'Carol');
  });
  afterAll(async () => {
    await real?.close();
    await fake?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    setConnectorRuntimeOverride(null);
    setProviderOverride(undefined);
  });

  async function connect(access: 'read' | 'write') {
    if (!connectionId) {
      const r = await carol.post(CONNECTOR_ROUTES.connect('fake-notes'), {});
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('connected');
      connectionId = r.body.connection.id;
    }
    expect((await carol.patch(CONNECTOR_ROUTES.connection(connectionId), { access })).status).toBe(200);
  }

  it('auto-runs search_notes and answers from it', async () => {
    await connect('write');
    const id = insertNoteRow(real.ctx, carol.userId, { text: 'Sea notes.' });
    const r = await chat(carol, id, { text: 'call tool search_notes with {"query":"tides"}' });
    expect(r.done!.text).toMatch(/^From fake_notes__search_notes: "Found: Field notes about tides"/);
    expect(r.done!.toolResults.find((x) => x.tool === 'connector')!.connector!.status).toBe('ok');
    expect(r.done!.sources.some((s) => s.url === 'https://fake.example/notes/1')).toBe(true);
    expect(fake.calls.filter((c) => c.tool === 'search_notes')).toHaveLength(1);
  });

  it('create_page waits for approval, then runs once', async () => {
    await connect('write');
    const id = insertNoteRow(real.ctx, carol.userId, { text: 'Sea notes.' });
    const r = await chat(carol, id, { text: 'call tool create_page with {"title":"Draft"}' });
    const [ev] = eventsOf(r, 'approval');
    expect(ev.approval).toMatchObject({ toolName: 'create_page', status: 'pending' });
    expect(fake.calls.filter((c) => c.tool === 'create_page')).toHaveLength(0);
    const res = await decide(carol, id, ev.approval.callId, 'approve', ev.approval.argsHash);
    expect(res.done!.id).toBe(r.done!.id);
    expect(res.done!.text).toContain('Created page Draft');
    expect(fake.calls.filter((c) => c.tool === 'create_page')).toHaveLength(1);
  });

  it("with access 'read', create_page is not offered", async () => {
    await connect('read');
    const spy = spyProvider();
    setProviderOverride(spy);
    const id = insertNoteRow(real.ctx, carol.userId, { text: 'Sea notes.' });
    const r = await chat(carol, id, { text: 'call tool create_page with {"title":"Draft"}' });
    expect(toolNames(spy.requests[0])).not.toContain('fake_notes__create_page');
    expect(eventsOf(r, 'approval')).toEqual([]);
  });
});
