import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { addThoughtMessage, insertThought, listThoughts } from '../../server/thoughts/repo';
import { threadNoteTitle, threadToMarkdown } from '../../server/thoughts/toNote';
import { AI_CALL_NAME } from '../../shared/brand';
import type { Thought } from '../../shared/types';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-th@example.com');
  bob = await t.login('bob-th@example.com');
});
afterAll(async () => { await t.close(); });

function seed(userId: string, quote = 'The sky is green.'): { noteId: string; thoughtId: string } {
  const noteId = insertNoteRow(t.ctx, userId, { title: 'Sky notes', text: quote });
  const thoughtId = insertThought(t.ctx, userId, { noteId, kind: 'question', origin: 'read', quote, blockId: 'b1' });
  addThoughtMessage(t.ctx, userId, { thoughtId, author: 'ai', text: 'What colour is it at noon?', sources: [{ n: 1, url: 'https://example.org/sky', title: 'Sky' }] });
  addThoughtMessage(t.ctx, userId, { thoughtId, author: 'user', text: 'Blue, mostly.' });
  return { noteId, thoughtId };
}

describe('thought routes', () => {
  it('lists open, resolved and dismissed threads with their messages', async () => {
    const { noteId, thoughtId } = seed(alice.userId);
    const other = insertThought(t.ctx, alice.userId, { noteId, kind: 'remark', origin: 'ask', quote: 'green', blockId: null });
    t.ctx.db.prepare("UPDATE thoughts SET status = 'dismissed' WHERE id = ?").run(other);
    const res = await alice.get(`/api/notes/${noteId}/thoughts`);
    expect(res.status).toBe(200);
    const list = res.body.thoughts as Thought[];
    expect(list.map((x) => x.id)).toEqual([thoughtId, other]);
    expect(list[0].messages.map((m) => m.author)).toEqual(['ai', 'user']);
    expect(list[1].status).toBe('dismissed');
  });

  it('resolves, dismisses, reopens and pins', async () => {
    const { thoughtId } = seed(alice.userId);
    const r1 = await alice.patch(`/api/thoughts/${thoughtId}`, { status: 'resolved' });
    expect(r1.status).toBe(200);
    expect(r1.body.thought).toMatchObject({ id: thoughtId, status: 'resolved', pinned: false });
    const r2 = await alice.patch(`/api/thoughts/${thoughtId}`, { pinned: true });
    expect(r2.body.thought).toMatchObject({ status: 'resolved', pinned: true });
    const r3 = await alice.patch(`/api/thoughts/${thoughtId}`, { status: 'dismissed', pinned: false });
    expect(r3.body.thought).toMatchObject({ status: 'dismissed', pinned: false });
    const r4 = await alice.patch(`/api/thoughts/${thoughtId}`, { status: 'open' });
    expect(r4.body.thought.status).toBe('open');
  });

  it('rejects bad patches with 400', async () => {
    const { thoughtId } = seed(alice.userId);
    expect((await alice.patch(`/api/thoughts/${thoughtId}`, {})).status).toBe(400);
    expect((await alice.patch(`/api/thoughts/${thoughtId}`, { status: 'gone' })).status).toBe(400);
    expect((await alice.patch(`/api/thoughts/${thoughtId}`, { pinned: 'yes' })).status).toBe(400);
    expect((await alice.patch(`/api/thoughts/${thoughtId}`, { status: 'open', quote: 'hack' })).status).toBe(400);
  });

  it('deletes a thread and its messages', async () => {
    const { noteId, thoughtId } = seed(alice.userId);
    const res = await alice.del(`/api/thoughts/${thoughtId}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(listThoughts(t.ctx, alice.userId, noteId)).toEqual([]);
    const n = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM thought_messages WHERE thought_id = ?').get(thoughtId) as { n: number };
    expect(Number(n.n)).toBe(0);
    expect((await alice.del(`/api/thoughts/${thoughtId}`)).status).toBe(404);
  });

  it('makes a note from a thread', async () => {
    const { thoughtId } = seed(alice.userId, 'The sky is green on Mars at noon.');
    const res = await alice.post(`/api/thoughts/${thoughtId}/to-note`, {});
    expect(res.status).toBe(201);
    expect(res.body.note.title).toBe('The sky is green on Mars at noon.');
    expect(typeof res.body.state).toBe('string');
    const text = await alice.get(`/api/notes/${res.body.note.id}/text`);
    expect(text.status).toBe(200);
    expect(text.body.text).toContain('The sky is green on Mars at noon.');
    expect(text.body.text).toContain('What colour is it at noon?');
    expect(text.body.text).toContain('Blue, mostly.');
  });

  it("returns 404 for another user's note and threads", async () => {
    const { noteId, thoughtId } = seed(alice.userId);
    expect((await bob.get(`/api/notes/${noteId}/thoughts`)).status).toBe(404);
    expect((await bob.patch(`/api/thoughts/${thoughtId}`, { status: 'resolved' })).status).toBe(404);
    expect((await bob.del(`/api/thoughts/${thoughtId}`)).status).toBe(404);
    expect((await bob.post(`/api/thoughts/${thoughtId}/to-note`, {})).status).toBe(404);
    expect((await bob.patch('/api/thoughts/does-not-exist', { status: 'resolved' })).status).toBe(404);
    // Untouched for Alice.
    expect(listThoughts(t.ctx, alice.userId, noteId)[0]).toMatchObject({ id: thoughtId, status: 'open' });
  });

  it('needs a session', async () => {
    const { thoughtId } = seed(alice.userId);
    expect((await t.anon.patch(`/api/thoughts/${thoughtId}`, { status: 'resolved' })).status).toBe(401);
  });

  describe('many at once (POST /api/notes/:id/thoughts/status)', () => {
    function three(): { noteId: string; ids: string[]; elsewhere: string } {
      const { noteId, thoughtId } = seed(alice.userId);
      const b = insertThought(t.ctx, alice.userId, { noteId, kind: 'remark', origin: 'read', quote: 'sky', blockId: 'b1' });
      const c = insertThought(t.ctx, alice.userId, { noteId, kind: 'question', origin: 'read', quote: 'green', blockId: 'b1' });
      const other = seed(alice.userId);
      return { noteId, ids: [thoughtId, b, c], elsewhere: other.thoughtId };
    }

    it('dismisses the given threads and returns the ones that changed', async () => {
      const { noteId, ids } = three();
      const res = await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids: ids.slice(0, 2), status: 'dismissed' });
      expect(res.status).toBe(200);
      const changed = res.body.thoughts as Thought[];
      expect(changed.map((x) => x.id)).toEqual(ids.slice(0, 2));
      expect(changed.every((x) => x.status === 'dismissed')).toBe(true);
      expect(changed[0].messages).toHaveLength(2);
      const now = listThoughts(t.ctx, alice.userId, noteId);
      expect(now.map((x) => x.status)).toEqual(['dismissed', 'dismissed', 'open']);
    });

    it('resolves, then reopens for Undo, and skips threads already in that state', async () => {
      const { noteId, ids } = three();
      expect((await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids, status: 'resolved' })).body.thoughts).toHaveLength(3);
      expect((await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids, status: 'resolved' })).body.thoughts).toHaveLength(0);
      const undo = await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids, status: 'open' });
      expect((undo.body.thoughts as Thought[]).map((x) => x.status)).toEqual(['open', 'open', 'open']);
    });

    it('leaves pinned state alone', async () => {
      const { noteId, ids } = three();
      t.ctx.db.prepare('UPDATE thoughts SET pinned = 1 WHERE id = ?').run(ids[1]);
      await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids, status: 'dismissed' });
      expect(listThoughts(t.ctx, alice.userId, noteId)[1]).toMatchObject({ status: 'dismissed', pinned: true });
    });

    it("never touches another note's or another user's threads", async () => {
      const { noteId, ids, elsewhere } = three();
      const bobs = seed(bob.userId);
      const res = await alice.post(`/api/notes/${noteId}/thoughts/status`, { ids: [ids[0], elsewhere, bobs.thoughtId], status: 'dismissed' });
      expect((res.body.thoughts as Thought[]).map((x) => x.id)).toEqual([ids[0]]);
      expect(listThoughts(t.ctx, bob.userId, bobs.noteId)[0].status).toBe('open');
      expect((await bob.post(`/api/notes/${noteId}/thoughts/status`, { ids, status: 'dismissed' })).status).toBe(404);
    });

    it('rejects bad requests with 400', async () => {
      const { noteId, ids } = three();
      const url = `/api/notes/${noteId}/thoughts/status`;
      expect((await alice.post(url, { ids: [], status: 'dismissed' })).status).toBe(400);
      expect((await alice.post(url, { ids, status: 'gone' })).status).toBe(400);
      expect((await alice.post(url, { ids })).status).toBe(400);
      expect((await alice.post(url, { ids, status: 'open', pinned: false })).status).toBe(400);
      expect((await alice.post(url, { ids: Array.from({ length: 501 }, (_, i) => `x${i}`), status: 'open' })).status).toBe(400);
    });
  });
});

describe('threadToMarkdown', () => {
  it('quotes the sentence, labels the voices and lists sources', () => {
    const th: Thought = {
      id: 't', noteId: 'n', kind: 'question', status: 'open', pinned: false, origin: 'read', quote: 'A claim.',
      blockId: null, occurrence: 0, personaId: null, personaVersionId: null, createdAt: 0, updatedAt: 0,
      messages: [
        { id: 'm1', thoughtId: 't', author: 'ai', text: 'Why?', svg: null, sources: [{ n: 1, url: 'https://example.org/a', title: 'A' }], createdAt: 0 },
        { id: 'm2', thoughtId: 't', author: 'user', text: 'Because.', svg: null, sources: [], createdAt: 0 },
        { id: 'm3', thoughtId: 't', author: 'ai', text: '', svg: '<svg></svg>', sources: [{ n: 1, url: 'javascript:alert(1)', title: 'x' }], createdAt: 0 },
      ],
    };
    const md = threadToMarkdown(th, 'My note');
    expect(md.startsWith('> A claim.')).toBe(true);
    expect(md).toContain(`**${AI_CALL_NAME}:** Why?`);
    expect(md).toContain('**Me:** Because.');
    expect(md).toContain('(a sketch)');
    expect(md).toContain('- [A](https://example.org/a)');
    expect(md).not.toContain('javascript:');
    expect(threadNoteTitle({ ...th, quote: 'word '.repeat(40) }).length).toBeLessThanOrEqual(81);
  });
});
