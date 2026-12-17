// OWNER: S14 settings-memory. "About you" memory: CRUD, limits, isolation, AI-facing repo.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { ROUTES } from '../../shared/api';
import type { Memory } from '../../shared/types';
import { addMemory, listMemories, MEMORY_MAX_CHARS, MEMORY_MAX_ITEMS } from '../../server/memory/repo';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-mem@example.com', 'Alice');
  bob = await t.login('bob-mem@example.com', 'Bob');
});
afterAll(async () => { await t.close(); });

describe('memory CRUD', () => {
  it('starts empty, then adds, lists, edits and deletes', async () => {
    expect((await alice.get(ROUTES.memory)).body).toEqual({ items: [] });

    const created = await alice.post<{ item: Memory }>(ROUTES.memory, { text: '  I teach   9th grade history.  ' });
    expect(created.status).toBe(201);
    expect(created.body.item.text).toBe('I teach 9th grade history.');
    expect(created.body.item.source).toBe('user');
    const id = created.body.item.id;

    const second = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'I write in British English.' });
    const list = await alice.get<{ items: Memory[] }>(ROUTES.memory);
    expect(list.body.items.map((m) => m.text)).toEqual(['I teach 9th grade history.', 'I write in British English.']);

    const edited = await alice.patch<{ item: Memory }>(ROUTES.memoryItem(id), { text: 'I teach 10th grade history.' });
    expect(edited.status).toBe(200);
    expect(edited.body.item.text).toBe('I teach 10th grade history.');
    expect(edited.body.item.id).toBe(id);
    expect(edited.body.item.createdAt).toBe(created.body.item.createdAt);

    const del = await alice.del(ROUTES.memoryItem(second.body.item.id));
    expect(del.body).toEqual({ ok: true });
    const after = await alice.get<{ items: Memory[] }>(ROUTES.memory);
    expect(after.body.items.map((m) => m.text)).toEqual(['I teach 10th grade history.']);

    expect((await alice.del(ROUTES.memoryItem(second.body.item.id))).status).toBe(404);
  });

  it('rejects empty, non-text and over-long items', async () => {
    expect((await alice.post(ROUTES.memory, { text: '   ' })).status).toBe(400);
    expect((await alice.post(ROUTES.memory, { text: 42 })).status).toBe(400);
    expect((await alice.post(ROUTES.memory, {})).status).toBe(400);
    expect((await alice.post(ROUTES.memory, { text: 'x'.repeat(MEMORY_MAX_CHARS + 1) })).status).toBe(400);
    const ok = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'y'.repeat(MEMORY_MAX_CHARS) });
    expect(ok.status).toBe(201);
    expect((await alice.patch(ROUTES.memoryItem(ok.body.item.id), { text: '' })).status).toBe(400);
    expect((await alice.patch(ROUTES.memoryItem(ok.body.item.id), { text: 'z'.repeat(MEMORY_MAX_CHARS + 1) })).status).toBe(400);
    await alice.del(ROUTES.memoryItem(ok.body.item.id));
  });

  it('does not duplicate the same text (case-insensitive)', async () => {
    const a = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'I coach a chess club.' });
    const b = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'i coach a CHESS club.' });
    expect(b.body.item.id).toBe(a.body.item.id);
    await alice.del(ROUTES.memoryItem(a.body.item.id));
  });

  it('keeps line breaks but trims each line', async () => {
    const r = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'Projects:\n  thesis   on tides  \n\n\n\nnewsletter' });
    expect(r.body.item.text).toBe('Projects:\nthesis on tides\n\nnewsletter');
    await alice.del(ROUTES.memoryItem(r.body.item.id));
  });
});

describe('memory isolation', () => {
  it("another user's item is 404 on edit and delete, and never listed", async () => {
    const mine = await alice.post<{ item: Memory }>(ROUTES.memory, { text: 'Private to Alice.' });
    const id = mine.body.item.id;

    expect((await bob.get<{ items: Memory[] }>(ROUTES.memory)).body.items).toEqual([]);
    const p = await bob.patch(ROUTES.memoryItem(id), { text: 'hijacked' });
    expect(p.status).toBe(404);
    expect(JSON.stringify(p.body)).not.toContain('Private to Alice');
    // Even with bad text, a foreign id is simply missing (no validation hint).
    expect((await bob.patch(ROUTES.memoryItem(id), { text: '' })).status).toBe(404);
    expect((await bob.del(ROUTES.memoryItem(id))).status).toBe(404);

    const still = await alice.get<{ items: Memory[] }>(ROUTES.memory);
    expect(still.body.items.find((m) => m.id === id)?.text).toBe('Private to Alice.');
    expect(listMemories(t.ctx, bob.userId)).toEqual([]);
    await alice.del(ROUTES.memoryItem(id));
  });

  it('needs a session', async () => {
    expect((await t.anon.get(ROUTES.memory)).status).toBe(401);
    expect((await t.anon.post(ROUTES.memory, { text: 'x' })).status).toBe(401);
  });
});

describe('memory repo (used by the AI and chat)', () => {
  it('chat-sourced items show up in the list the person sees, marked as chat', async () => {
    const m = addMemory(t.ctx, bob.userId, 'I am preparing a talk on soil health.', 'chat');
    const list = await bob.get<{ items: Memory[] }>(ROUTES.memory);
    expect(list.body.items).toEqual([expect.objectContaining({ id: m.id, source: 'chat', text: m.text })]);
    // Editing keeps where it came from.
    const e = await bob.patch<{ item: Memory }>(ROUTES.memoryItem(m.id), { text: 'I am preparing a talk on soil.' });
    expect(e.body.item.source).toBe('chat');
    // The AI reads exactly what the person sees.
    expect(listMemories(t.ctx, bob.userId).map((x) => x.text)).toEqual(['I am preparing a talk on soil.']);
    await bob.del(ROUTES.memoryItem(m.id));
  });

  it('caps the number of items per person', async () => {
    const u = await t.login('carol-mem@example.com');
    for (let i = 0; i < MEMORY_MAX_ITEMS; i++) addMemory(t.ctx, u.userId, `fact number ${i}`, 'user');
    const r = await u.post(ROUTES.memory, { text: 'one more' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('memory_full');
    expect(() => addMemory(t.ctx, u.userId, 'one more', 'chat')).toThrow();
  });
});
