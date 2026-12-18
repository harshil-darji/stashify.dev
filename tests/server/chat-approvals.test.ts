// OWNER: Slice C. Approvals for app calls that change things (or come from unreviewed apps):
// the turn pauses with nothing run, the decision is bound to a hash of the exact arguments and
// is single use, and allowing or declining continues the same AI message.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { setProviderOverride } from '../../server/ai/provider/index';
import { argsHash, setConnectorRuntimeOverride } from '../../server/connectors/contract';
import { APPROVAL_TTL_MS, CONNECTOR_ROUTES, type ToolApproval } from '../../shared/connectors';
import type { ChatMessage } from '../../shared/types';
import { StubRuntime, chat, decide, eventsOf, spyProvider, type SseResult } from './chat-tools.stub';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let stub: StubRuntime;

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-approve@example.com', 'Alice');
  bob = await t.login('bob-approve@example.com', 'Bob');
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
  setProviderOverride(spyProvider());
});
afterEach(() => {
  setConnectorRuntimeOverride(null);
  setProviderOverride(undefined);
});

const note = (c: TestClient = alice) => insertNoteRow(t.ctx, c.userId, { text: 'Notes about the sea.' });
const row = (callId: string) => t.ctx.db.prepare('SELECT * FROM chat_tool_calls WHERE id = ?').get(callId) as any;
const history = async (c: TestClient, noteId: string) => (await c.get<{ messages: ChatMessage[] }>(`/api/notes/${noteId}/chat`)).body.messages;

async function paused(text = 'call tool create_page with {"title":"Draft"}', c: TestClient = alice): Promise<{ noteId: string; r: SseResult; approval: ToolApproval }> {
  const noteId = note(c);
  const r = await chat(c, noteId, { text });
  const approvals = eventsOf(r, 'approval');
  expect(approvals).toHaveLength(1);
  return { noteId, r, approval: approvals[0].approval };
}

describe('pausing', () => {
  it('create_page pauses with exactly one approval and nothing reaches the app', async () => {
    const conn = stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    expect(stub.calls).toEqual([]);
    expect(approval).toMatchObject({
      connectionId: conn.id, connectorId: 'fake-notes', connectorName: 'Fake Notes', toolName: 'create_page',
      effect: 'write', reviewed: true, argsJson: '{"title":"Draft"}', status: 'pending',
    });
    expect(approval.argsHash).toBe(argsHash(conn.id, 'create_page', { title: 'Draft' }));
    expect(approval.expiresAt - approval.createdAt).toBe(APPROVAL_TTL_MS);
    expect(r.done!.approvals).toHaveLength(1);
    expect(r.done!.approvals![0].status).toBe('pending');
    expect(r.done!.id).toBe(eventsOf(r, 'start')[0].messageId);
    expect(row(approval.callId)).toMatchObject({ status: 'pending', message_id: r.done!.id, args_hash: approval.argsHash });

    const msgs = await history(alice, noteId);
    expect(msgs).toHaveLength(2);
    expect(msgs[1].approvals![0]).toMatchObject({ callId: approval.callId, status: 'pending' });
    const turn = t.ctx.db.prepare('SELECT * FROM chat_pending_turns WHERE message_id = ?').get(r.done!.id) as any;
    expect(turn.user_id).toBe(alice.userId);
  });

  it('arguments are stored canonically (sorted keys) and hashed over them', async () => {
    const conn = stub.connect({ userId: alice.userId });
    const { approval } = await paused('call tool create_page with {"title":"Z","after":"a1","color":null}');
    expect(approval.argsJson).toBe('{"after":"a1","color":null,"title":"Z"}');
    expect(approval.argsHash).toBe(argsHash(conn.id, 'create_page', { color: null, title: 'Z', after: 'a1' }));
  });

  it('destructive calls ask too', async () => {
    stub.connect({ userId: alice.userId });
    const { approval } = await paused('call tool delete_page with {"id":"7"}');
    expect(approval).toMatchObject({ toolName: 'delete_page', effect: 'destructive' });
    expect(stub.calls).toEqual([]);
  });

  it("a custom (unreviewed) server's read tool still asks", async () => {
    stub.connect({ userId: alice.userId, connectorId: 'custom-1234', name: 'My server', reviewed: false });
    const { approval } = await paused('call tool search_notes with {"query":"tides"}');
    expect(approval).toMatchObject({ toolName: 'search_notes', effect: 'read', reviewed: false, connectorName: 'My server' });
    expect(stub.calls).toEqual([]);
  });

  it('reads earlier in the same round run before the pause; text so far is kept', async () => {
    stub.connect({ userId: alice.userId });
    const { r } = await paused('call tool search_notes with {"query":"tides"} then call tool create_page with {"title":"Draft"}');
    expect(stub.calls.map((c) => c.toolName)).toEqual(['search_notes']);
    expect(r.done!.toolResults.find((x) => x.tool === 'connector')!.connector!.status).toBe('ok');
    expect(r.done!.sources).toEqual([{ n: 1, url: 'https://fake.example/notes/1', title: 'Field notes' }]);
    expect(r.done!.text).toBe('');
  });
});

describe('deciding', () => {
  it('approving with the right hash runs the stored arguments once and updates the same message', async () => {
    const conn = stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    const aiId = r.done!.id;

    const res = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(res.status).toBe(200);
    expect(res.events[0]).toMatchObject({ type: 'start', messageId: aiId });
    expect(stub.calls).toEqual([{ userId: alice.userId, connectionId: conn.id, toolName: 'create_page', args: { title: 'Draft' } }]);
    const tool = eventsOf(res, 'tool').find((e) => e.result.tool === 'connector')!;
    expect(tool.result.connector).toMatchObject({ callId: approval.callId, status: 'ok', toolName: 'create_page' });
    expect(res.text).toBe('From fake_notes__create_page: "Created page Draft"');
    expect(res.done!.id).toBe(aiId);
    expect(res.done!.text).toBe('From fake_notes__create_page: "Created page Draft"');
    expect(res.done!.approvals).toEqual([{ ...approval, status: 'done' }]);
    expect(row(approval.callId)).toMatchObject({ status: 'done', result_text: 'Created page Draft' });
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM chat_pending_turns WHERE message_id = ?').get(aiId)).toEqual({ n: 0 });

    const msgs = await history(alice, noteId);
    expect(msgs).toHaveLength(2);
    expect(msgs[1]).toMatchObject({ id: aiId, text: 'From fake_notes__create_page: "Created page Draft"' });
    expect(msgs[1].approvals![0].status).toBe('done');

    // Single use.
    const again = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(again.status).toBe(409);
    expect(again.json.error).toBe('already_decided');
    expect(stub.calls).toHaveLength(1);
  });

  it('a wrong hash is 409 args_changed and nothing runs; the call still waits', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused();
    const wrong = argsHash(approval.connectionId, 'create_page', { title: 'Something else' });
    const res = await decide(alice, noteId, approval.callId, 'approve', wrong);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('args_changed');
    expect(stub.calls).toEqual([]);
    expect(row(approval.callId).status).toBe('pending');
    const ok = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(ok.status).toBe(200);
    expect(stub.calls).toHaveLength(1);
  });

  it('a malformed decision is 400', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused();
    expect((await decide(alice, noteId, approval.callId, 'approve', 'nope')).status).toBe(400);
    const res = await alice.post(CONNECTOR_ROUTES.approve(noteId, approval.callId), { decision: 'maybe', argsHash: approval.argsHash });
    expect(res.status).toBe(400);
    expect(stub.calls).toEqual([]);
  });

  it('declining says so, runs nothing, and records the decline', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused('call tool delete_page with {"id":"7"}');
    const res = await decide(alice, noteId, approval.callId, 'deny', approval.argsHash);
    expect(res.status).toBe(200);
    expect(stub.calls).toEqual([]);
    expect(res.done!.text).toBe('Okay, I left fake_notes__delete_page alone.');
    expect(res.done!.approvals![0].status).toBe('denied');
    expect(res.done!.toolResults.find((x) => x.tool === 'connector')).toMatchObject({
      output: 'The writer declined this call. Do not retry it.', connector: { status: 'denied', toolName: 'delete_page' },
    });
    expect(row(approval.callId).status).toBe('denied');
  });

  it('a forced expiry is 410, marks it expired, and nothing runs', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    t.ctx.db.prepare('UPDATE chat_tool_calls SET expires_at = ? WHERE id = ?').run(t.ctx.now() - 1, approval.callId);
    const res = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(res.status).toBe(410);
    expect(res.json.error).toBe('approval_expired');
    expect(stub.calls).toEqual([]);
    expect(row(approval.callId).status).toBe('expired');
    const msgs = await history(alice, noteId);
    expect(msgs.find((m) => m.id === r.done!.id)!.approvals![0].status).toBe('expired');
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM chat_pending_turns WHERE message_id = ?').get(r.done!.id)).toEqual({ n: 0 });
  });

  it('history reports a pending approval past its deadline as expired', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    const old = JSON.stringify([{ ...approval, expiresAt: t.ctx.now() - 1 }]);
    t.ctx.db.prepare('UPDATE chat_messages SET approvals_json = ? WHERE id = ?').run(old, r.done!.id);
    const msgs = await history(alice, noteId);
    expect(msgs[1].approvals![0].status).toBe('expired');
  });

  it("another user's decision is 404 (their own note or the owner's), and nothing runs", async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused();
    const onOwners = await decide(bob, noteId, approval.callId, 'approve', approval.argsHash);
    expect(onOwners.status).toBe(404);
    const bobNote = note(bob);
    const onTheirs = await decide(bob, bobNote, approval.callId, 'approve', approval.argsHash);
    expect(onTheirs.status).toBe(404);
    // The right user on the wrong note is 404 too.
    const otherNote = note(alice);
    expect((await decide(alice, otherNote, approval.callId, 'approve', approval.argsHash)).status).toBe(404);
    expect(stub.calls).toEqual([]);
    expect(row(approval.callId).status).toBe('pending');
  });

  it('an unknown call id is 404', async () => {
    const res = await decide(alice, note(), 'b3a7f7a2-0000-4000-8000-000000000000', 'approve', 'a'.repeat(64));
    expect(res.status).toBe(404);
  });

  it('a new message expires the pending call; it can no longer be approved', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    const next = await chat(alice, noteId, { text: 'never mind, what else?' });
    expect(next.status).toBe(200);
    expect(row(approval.callId).status).toBe('expired');
    const msgs = await history(alice, noteId);
    expect(msgs.find((m) => m.id === r.done!.id)!.approvals![0].status).toBe('expired');
    const res = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(res.status).toBe(409);
    expect(stub.calls).toEqual([]);
  });

  it('clearing the chat expires the pending call', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused();
    expect((await alice.del(`/api/notes/${noteId}/chat`)).status).toBe(200);
    expect(row(approval.callId).status).toBe('expired');
    expect((await decide(alice, noteId, approval.callId, 'approve', approval.argsHash)).status).toBe(409);
  });

  it('a call whose paused turn is gone never runs', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused();
    t.ctx.db.prepare('DELETE FROM chat_pending_turns WHERE message_id = ?').run(r.done!.id);
    const res = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(res.status).toBe(200);
    expect(eventsOf(res, 'error')).toHaveLength(1);
    expect(stub.calls).toEqual([]);
    expect(row(approval.callId).status).toBe('expired');
  });

  it('access turned off after the pause: the approved call fails safely at call time', async () => {
    const conn = stub.connect({ userId: alice.userId });
    const { noteId, approval } = await paused();
    stub.setAccess(conn, 'off');
    const res = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(res.status).toBe(200);
    expect(stub.calls).toEqual([]);
    expect(res.done!.approvals![0].status).toBe('error');
    expect(res.done!.toolResults.find((x) => x.tool === 'connector')).toMatchObject({
      output: 'Error: This app is no longer connected or allowed.', connector: { status: 'error' },
    });
    expect(row(approval.callId).status).toBe('error');
  });
});

describe('several calls in one turn', () => {
  it('pauses again for the next call in the queue, on the same message, then finishes', async () => {
    stub.connect({ userId: alice.userId });
    const { noteId, r, approval } = await paused('call tool create_page with {"title":"A"} and call tool delete_page with {"id":"9"}');
    const aiId = r.done!.id;

    const first = await decide(alice, noteId, approval.callId, 'approve', approval.argsHash);
    expect(stub.calls.map((c) => c.toolName)).toEqual(['create_page']);
    const second = eventsOf(first, 'approval');
    expect(second).toHaveLength(1);
    expect(second[0].approval).toMatchObject({ toolName: 'delete_page', argsJson: '{"id":"9"}', status: 'pending' });
    expect(first.done!.id).toBe(aiId);
    expect(first.done!.approvals!.map((a) => a.status)).toEqual(['done', 'pending']);

    const last = await decide(alice, noteId, second[0].approval.callId, 'deny', second[0].approval.argsHash);
    expect(last.done!.id).toBe(aiId);
    expect(last.done!.text).toBe('From fake_notes__create_page: "Created page A" Okay, I left fake_notes__delete_page alone.');
    expect(last.done!.approvals!.map((a) => a.status)).toEqual(['done', 'denied']);
    expect(stub.calls).toHaveLength(1);

    const msgs = await history(alice, noteId);
    expect(msgs).toHaveLength(2);
    expect(msgs[1].toolResults.filter((x) => x.tool === 'connector').map((x) => x.connector!.status)).toEqual(['ok', 'denied']);
  });
});
