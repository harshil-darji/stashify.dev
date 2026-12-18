// S03 notes-sync: notes + folders CRUD, Markdown -> Yjs state, server text derivation, FTS, isolation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { markdownToState, createNote } from '../../server/notes/create';
import { deriveFromUpdate } from '../../server/notes/ytext';
import { getOwnedNote, noteBlocks, rowToNoteMeta } from '../../server/notes/access';
import { BLOCK_ID_ATTR, Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import type { NoteList, NoteWithState, FolderList } from '../../shared/api';

const ftsRows = (t: TestServer, noteId: string) =>
  t.ctx.db.prepare('SELECT title, body, user_id FROM notes_fts WHERE note_id = ?').all(noteId) as { title: string; body: string; user_id: string }[];

const docOf = (state: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  return d;
};

/** Depth-first list of element node names. */
function names(node: Y.XmlFragment | Y.XmlElement, out: string[] = []): string[] {
  for (const c of node.toArray()) {
    if (c instanceof Y.XmlElement) { out.push(c.nodeName); names(c, out); }
  }
  return out;
}

function findAll(node: Y.XmlFragment | Y.XmlElement, name: string, out: Y.XmlElement[] = []): Y.XmlElement[] {
  for (const c of node.toArray()) {
    if (c instanceof Y.XmlElement) { if (c.nodeName === name) out.push(c); findAll(c, name, out); }
  }
  return out;
}

describe('markdownToState + deriveFromUpdate', () => {
  const md = [
    '# Big title',
    '',
    'A **bold** and *italic* line with `code`, a [link](https://example.org) and $x^2$ math.',
    'Second line joins.  ',
    'After a hard break.',
    '',
    '## Lists',
    '',
    '- one',
    '- two',
    '  - nested',
    '',
    '1. first',
    '2. second',
    '',
    '- [ ] open task',
    '- [x] done task',
    '',
    '> quoted words',
    '',
    '```ts',
    'const a = 1;',
    'const b = 2;',
    '```',
    '',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '---',
    '',
    'The end.',
  ].join('\n');

  it('produces Tiptap node names and attributes', () => {
    const doc = docOf(markdownToState('My title', md));
    expect(doc.getText(Y_TITLE_FIELD).toString()).toBe('My title');
    const frag = doc.getXmlFragment(Y_BODY_FIELD);
    const n = names(frag);
    for (const t of ['heading', 'paragraph', 'bulletList', 'listItem', 'orderedList', 'taskList', 'taskItem', 'blockquote',
      'codeBlock', 'table', 'tableRow', 'tableHeader', 'tableCell', 'blockMath', 'horizontalRule', 'inlineMath', 'hardBreak']) {
      expect(n, t).toContain(t);
    }
    const headings = findAll(frag, 'heading');
    expect(headings.map((h) => h.getAttribute('level'))).toEqual([1, 2]);
    const tasks = findAll(frag, 'taskItem');
    expect(tasks.map((t) => t.getAttribute('checked'))).toEqual([false, true]);
    expect(findAll(frag, 'codeBlock')[0].getAttribute('language')).toBe('ts');
    expect(findAll(frag, 'blockMath')[0].getAttribute('latex')).toBe('E = mc^2');
    expect(findAll(frag, 'inlineMath')[0].getAttribute('latex')).toBe('x^2');
    // nested list inside the second item
    const items = findAll(frag, 'listItem');
    expect(names(items[1])).toContain('bulletList');
    // every textblock has a unique blockId
    const ids = [...findAll(frag, 'paragraph'), ...findAll(frag, 'heading'), ...findAll(frag, 'codeBlock')]
      .map((e) => e.getAttribute(BLOCK_ID_ATTR) as string);
    expect(ids.every((id) => typeof id === 'string' && id.length >= 8)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('turns marks into XmlText formatting attributes', () => {
    const doc = docOf(markdownToState('', 'A **bold** and *italic* with `code` and [link](https://example.org) ~~gone~~.'));
    const p = findAll(doc.getXmlFragment(Y_BODY_FIELD), 'paragraph')[0];
    const delta = (p.toArray()[0] as Y.XmlText).toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
    const by = (s: string) => delta.find((d) => d.insert === s)?.attributes ?? {};
    expect(by('bold')).toEqual({ bold: {} });
    expect(by('italic')).toEqual({ italic: {} });
    expect(by('code')).toEqual({ code: {} });
    expect(by('link')).toEqual({ link: { href: 'https://example.org' } });
    expect(by('gone')).toEqual({ strike: {} });
    expect(by('A ')).toEqual({});
  });

  it('derives the expected blocks (text, types, leaf text)', () => {
    const d = deriveFromUpdate(markdownToState('My title', md));
    expect(d.title).toBe('My title');
    const texts = d.blocks.map((b) => [b.type, b.text]);
    expect(texts).toEqual([
      ['heading', 'Big title'],
      ['paragraph', 'A bold and italic line with code, a link and $x^2$ math. Second line joins.\nAfter a hard break.'],
      ['heading', 'Lists'],
      ['paragraph', 'one'],
      ['paragraph', 'two'],
      ['paragraph', 'nested'],
      ['paragraph', 'first'],
      ['paragraph', 'second'],
      ['paragraph', 'open task'],
      ['paragraph', 'done task'],
      ['paragraph', 'quoted words'],
      ['codeBlock', 'const a = 1;\nconst b = 2;'],
      ['paragraph', 'A'],
      ['paragraph', 'B'],
      ['paragraph', '1'],
      ['paragraph', '2'],
      ['paragraph', 'The end.'],
    ]);
    expect(d.text).toBe(d.blocks.map((b) => b.text).join('\n\n'));
    expect(d.blocks.every((b) => b.blockId.length > 0)).toBe(true);
  });

  it('keeps the writer\'s words when Markdown is odd', () => {
    const d = deriveFromUpdate(markdownToState('', 'snake_case_name costs $5 and $10, 2 * 3 * 4, an unclosed **bold\n\n$$\nnot closed'));
    expect(d.blocks[0].text).toBe('snake_case_name costs $5 and $10, 2 * 3 * 4, an unclosed **bold');
    expect(d.text).toContain('not closed');
  });

  it('handles empty input and null state', () => {
    const d = deriveFromUpdate(markdownToState('', ''));
    expect(d.blocks).toHaveLength(1);
    expect(d.blocks[0].text).toBe('');
    expect(deriveFromUpdate(null)).toEqual({ title: '', blocks: [], text: '' });
    expect(deriveFromUpdate(new Uint8Array([1, 2, 3]))).toEqual({ title: '', blocks: [], text: '' });
  });
});

describe('notes and folders API', () => {
  let t: TestServer;
  let alice: TestClient;
  let bob: TestClient;

  beforeAll(async () => {
    t = await startTestServer();
    alice = await t.login('alice-notes@example.com');
    bob = await t.login('bob-notes@example.com');
  });
  afterAll(async () => { await t.close(); });

  it('creates a note from Markdown, returns state and derived text, indexes FTS', async () => {
    const res = await alice.post<NoteWithState>('/api/notes', { title: 'Trip plan', markdown: '# Day one\n\nWalk the **old town**.' });
    expect(res.status).toBe(201);
    const { note, state } = res.body;
    expect(note.title).toBe('Trip plan');
    expect(note.readMode).toBe('auto');
    expect(note.webEnabled).toBe(false);
    expect(deriveFromUpdate(Buffer.from(state, 'base64')).text).toBe('Day one\n\nWalk the old town.');
    const text = await alice.get(`/api/notes/${note.id}/text`);
    expect(text.status).toBe(200);
    expect(text.body.title).toBe('Trip plan');
    expect(text.body.text).toBe('Day one\n\nWalk the old town.');
    expect(text.body.blocks.map((b: { type: string }) => b.type)).toEqual(['heading', 'paragraph']);
    expect(ftsRows(t, note.id)).toEqual([{ title: 'Trip plan', body: 'Day one\n\nWalk the old town.', user_id: alice.userId }]);
    const again = await alice.get<NoteWithState>(`/api/notes/${note.id}`);
    expect(again.body.state).toBe(state);
  });

  it('defaults readMode and web from prefs', async () => {
    t.ctx.db.prepare('UPDATE users SET prefs_json = ? WHERE id = ?').run(JSON.stringify({ defaultMode: 'ask', webDefault: true }), alice.userId);
    const res = await alice.post<NoteWithState>('/api/notes', { title: 'Prefs' });
    expect(res.body.note.readMode).toBe('ask');
    expect(res.body.note.webEnabled).toBe(true);
    t.ctx.db.prepare('UPDATE users SET prefs_json = ? WHERE id = ?').run('{}', alice.userId);
  });

  it('accepts a client-chosen id idempotently and rejects bad ones', async () => {
    const id = 'client-made-id-0001';
    const a = await alice.post<NoteWithState>('/api/notes', { id, title: 'Offline born' });
    expect(a.status).toBe(201);
    expect(a.body.note.id).toBe(id);
    const b = await alice.post<NoteWithState>('/api/notes', { id, title: 'Offline born' });
    expect(b.body.note.id).toBe(id);
    expect(b.body.state).toBe(a.body.state);
    expect((await bob.post('/api/notes', { id, title: 'Steal' })).status).toBe(409);
    expect((await alice.post('/api/notes', { id: 'bad id!' })).status).toBe(400);
  });

  it('files "Folder / Name" paths into folders (created once, case-insensitively)', async () => {
    const a = await alice.post<NoteWithState>('/api/notes', { path: 'Ideas / Plan' });
    const b = await alice.post<NoteWithState>('/api/notes', { path: 'ideas/ Second' });
    expect(a.body.note.title).toBe('Plan');
    expect(b.body.note.title).toBe('Second');
    expect(a.body.note.folderId).toBeTruthy();
    expect(b.body.note.folderId).toBe(a.body.note.folderId);
    const folders = await alice.get<FolderList>('/api/folders');
    expect(folders.body.folders.filter((f) => f.name.toLowerCase() === 'ideas')).toHaveLength(1);
  });

  it('lists with snippet, openThoughts, folder filter, search, sort and paging', async () => {
    const long = 'word '.repeat(80);
    const n = await alice.post<NoteWithState>('/api/notes', { title: 'Zebra list test', markdown: long });
    t.ctx.db.prepare(
      `INSERT INTO thoughts (id, user_id, note_id, kind, status, origin, quote, created_at, updated_at)
       VALUES ('th-open-1', ?, ?, 'question', 'open', 'read', 'word', 1, 1), ('th-res-1', ?, ?, 'question', 'resolved', 'read', 'word', 1, 1)`,
    ).run(alice.userId, n.body.note.id, alice.userId, n.body.note.id);
    const list = await alice.get<NoteList>('/api/notes');
    const item = list.body.notes.find((x) => x.id === n.body.note.id)!;
    expect(item.openThoughts).toBe(1);
    expect(item.snippet.length).toBeLessThanOrEqual(140);
    expect(item.snippet.startsWith('word word')).toBe(true);
    expect(list.body.total).toBe(list.body.notes.length);

    const byTitle = await alice.get<NoteList>('/api/notes?sort=title');
    const titles = byTitle.body.notes.map((x) => x.title).filter(Boolean);
    expect(titles).toEqual([...titles].sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base' })));

    const q = await alice.get<NoteList>('/api/notes?q=zebra');
    expect(q.body.notes.map((x) => x.id)).toEqual([n.body.note.id]);
    const pct = await alice.get<NoteList>('/api/notes?q=%25');
    expect(pct.status).toBe(200);
    expect(pct.body.notes).toHaveLength(0);

    const folderId = (await alice.get<FolderList>('/api/folders')).body.folders[0].id;
    const inFolder = await alice.get<NoteList>(`/api/notes?folderId=${folderId}`);
    expect(inFolder.body.notes.every((x) => x.folderId === folderId)).toBe(true);
    const none = await alice.get<NoteList>('/api/notes?folderId=none');
    expect(none.body.notes.every((x) => x.folderId === null)).toBe(true);

    const page1 = await alice.get<NoteList>('/api/notes?limit=2');
    expect(page1.body.notes).toHaveLength(2);
    expect(page1.body.nextCursor).toBe('2');
    const page2 = await alice.get<NoteList>(`/api/notes?limit=2&cursor=${page1.body.nextCursor}`);
    expect(page2.body.notes[0].id).not.toBe(page1.body.notes[0].id);
  });

  it('patches meta with validation (last writer wins)', async () => {
    const { body } = await alice.post<NoteWithState>('/api/notes', { title: 'Meta' });
    const id = body.note.id;
    const p = await alice.patch(`/api/notes/${id}`, { readMode: 'ask', goal: 'Quiz me', webEnabled: true, voiceEnabled: true });
    expect(p.status).toBe(200);
    expect(p.body.note).toMatchObject({ readMode: 'ask', goal: 'Quiz me', webEnabled: true, voiceEnabled: true });
    expect((await alice.patch(`/api/notes/${id}`, { readMode: 'loud' })).status).toBe(400);
    expect((await alice.patch(`/api/notes/${id}`, { webEnabled: 'yes' })).status).toBe(400);
    expect(body.note.cowriter).toBe(false);
    expect((await alice.patch(`/api/notes/${id}`, { cowriter: true })).body.note.cowriter).toBe(true);
    expect((await alice.get<NoteWithState>(`/api/notes/${id}`)).body.note.cowriter).toBe(true);
    expect((await alice.patch(`/api/notes/${id}`, { cowriter: 'on' })).status).toBe(400);
    expect((await alice.patch(`/api/notes/${id}`, { goal: 'x'.repeat(5000) })).status).toBe(400);
    expect((await alice.patch(`/api/notes/${id}`, { personaId: 'not-a-persona-id' })).status).toBe(404);
    const bobFolder = await bob.post('/api/folders', { name: 'Bob only' });
    expect((await alice.patch(`/api/notes/${id}`, { folderId: bobFolder.body.folder.id })).status).toBe(404);
    const mine = await alice.post('/api/folders', { name: 'Meta folder' });
    const moved = await alice.patch(`/api/notes/${id}`, { folderId: mine.body.folder.id });
    expect(moved.body.note.folderId).toBe(mine.body.folder.id);
    const out = await alice.patch(`/api/notes/${id}`, { folderId: null });
    expect(out.body.note.folderId).toBeNull();
  });

  it('soft-deletes and restores, keeping FTS in step', async () => {
    const { body } = await alice.post<NoteWithState>('/api/notes', { title: 'Delete me', markdown: 'Some words' });
    const id = body.note.id;
    expect(ftsRows(t, id)).toHaveLength(1);
    expect((await alice.del(`/api/notes/${id}`)).body).toEqual({ ok: true });
    expect((await alice.get(`/api/notes/${id}`)).status).toBe(404);
    expect((await alice.get<NoteList>('/api/notes')).body.notes.some((n) => n.id === id)).toBe(false);
    expect(ftsRows(t, id)).toHaveLength(0);
    expect((await bob.post(`/api/notes/${id}/restore`)).status).toBe(404);
    const r = await alice.post(`/api/notes/${id}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.note.id).toBe(id);
    expect(ftsRows(t, id)).toEqual([{ title: 'Delete me', body: 'Some words', user_id: alice.userId }]);
    expect((await alice.get(`/api/notes/${id}`)).status).toBe(200);
  });

  it('duplicates content and meta, not threads', async () => {
    const { body } = await alice.post<NoteWithState>('/api/notes', { title: 'Original', markdown: '- [x] keep me\n\n```py\nprint(1)\n```' });
    await alice.patch(`/api/notes/${body.note.id}`, { goal: 'Be brief', readMode: 'ask', cowriter: true });
    t.ctx.db.prepare(
      `INSERT INTO thoughts (id, user_id, note_id, kind, origin, quote, created_at, updated_at) VALUES ('th-dup-1', ?, ?, 'question', 'read', 'keep me', 1, 1)`,
    ).run(alice.userId, body.note.id);
    const d = await alice.post<NoteWithState>(`/api/notes/${body.note.id}/duplicate`);
    expect(d.status).toBe(200);
    expect(d.body.note.id).not.toBe(body.note.id);
    expect(d.body.note.title).toBe('Original (copy)');
    expect(d.body.note).toMatchObject({ goal: 'Be brief', readMode: 'ask', cowriter: true });
    const text = await alice.get(`/api/notes/${d.body.note.id}/text`);
    expect(text.body.text).toBe('keep me\n\nprint(1)');
    const th = t.ctx.db.prepare('SELECT COUNT(*) AS c FROM thoughts WHERE note_id = ?').get(d.body.note.id) as { c: number };
    expect(th.c).toBe(0);
    expect((await bob.post(`/api/notes/${body.note.id}/duplicate`)).status).toBe(404);
  });

  it('folders CRUD: create, duplicate name 409, rename, reorder, delete moves notes out', async () => {
    const f = await alice.post('/api/folders', { name: '  Drafts  ' });
    expect(f.status).toBe(201);
    expect(f.body.folder.name).toBe('Drafts');
    expect((await alice.post('/api/folders', { name: 'drafts' })).status).toBe(409);
    expect((await alice.post('/api/folders', { name: '' })).status).toBe(400);
    expect((await alice.post('/api/folders', { name: 'a/b' })).status).toBe(400);
    expect((await alice.post('/api/folders', { name: 'x'.repeat(81) })).status).toBe(400);
    expect((await bob.post('/api/folders', { name: 'Drafts' })).status).toBe(201); // per user

    const id = f.body.folder.id;
    const ren = await alice.patch(`/api/folders/${id}`, { name: 'Early drafts', sortOrder: 7 });
    expect(ren.body.folder).toMatchObject({ name: 'Early drafts', sortOrder: 7 });
    expect((await alice.patch(`/api/folders/${id}`, { sortOrder: 1.5 })).status).toBe(400);
    await alice.post('/api/folders', { name: 'Taken' });
    expect((await alice.patch(`/api/folders/${id}`, { name: 'taken' })).status).toBe(409);

    const n = await alice.post<NoteWithState>('/api/notes', { title: 'Filed', folderId: id });
    expect(n.body.note.folderId).toBe(id);
    expect((await alice.del(`/api/folders/${id}`)).body).toEqual({ ok: true });
    expect((await alice.get(`/api/notes/${n.body.note.id}`)).body.note.folderId).toBeNull();
    expect((await alice.get<FolderList>('/api/folders')).body.folders.some((x) => x.id === id)).toBe(false);
  });

  it('cross-user ids are 404 on every note and folder route', async () => {
    const { body } = await alice.post<NoteWithState>('/api/notes', { title: 'Private', markdown: 'secret words' });
    const id = body.note.id;
    const folder = (await alice.post('/api/folders', { name: 'Private folder' })).body.folder.id;
    const sv = Buffer.from(Y.encodeStateVector(new Y.Doc())).toString('base64');
    const checks = await Promise.all([
      bob.get(`/api/notes/${id}`),
      bob.get(`/api/notes/${id}/text`),
      bob.patch(`/api/notes/${id}`, { goal: 'hijack' }),
      bob.del(`/api/notes/${id}`),
      bob.post(`/api/notes/${id}/restore`),
      bob.post(`/api/notes/${id}/duplicate`),
      bob.post(`/api/notes/${id}/sync`, { update: null, stateVector: sv }),
      bob.patch(`/api/folders/${folder}`, { name: 'mine now' }),
      bob.del(`/api/folders/${folder}`),
      bob.post('/api/notes', { title: 'x', folderId: folder }),
    ]);
    for (const c of checks) {
      expect(c.status).toBe(404);
      expect(JSON.stringify(c.body)).not.toContain('secret');
    }
    expect((await bob.get<NoteList>('/api/notes')).body.notes.some((n) => n.id === id)).toBe(false);
    expect((await bob.get<FolderList>('/api/folders')).body.folders.some((f) => f.id === folder)).toBe(false);
    // nothing changed for Alice
    const still = await alice.get<NoteWithState>(`/api/notes/${id}`);
    expect(still.body.note.goal).toBe('');
    expect((await alice.get<FolderList>('/api/folders')).body.folders.some((f) => f.id === folder)).toBe(true);
    expect((await t.anon.get(`/api/notes/${id}`)).status).toBe(401);
  });

  it('materialises a Yjs state once for rows that only have text', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { title: 'Legacy', text: 'First para.\n\nSecond *para*.' });
    const a = await alice.get<NoteWithState>(`/api/notes/${id}`);
    const b = await alice.get<NoteWithState>(`/api/notes/${id}`);
    expect(a.body.state).toBe(b.body.state);
    expect(deriveFromUpdate(Buffer.from(a.body.state, 'base64')).blocks.map((x) => x.text)).toEqual(['First para.', 'Second *para*.']);
  });

  it('createNote / getOwnedNote / rowToNoteMeta / noteBlocks work directly', () => {
    const row = createNote(t.ctx, alice.userId, { title: 'Direct', markdown: 'Hello there.', isWelcome: true, goal: 'g' });
    const fetched = getOwnedNote(t.ctx, alice.userId, row.id);
    expect(rowToNoteMeta(fetched)).toMatchObject({ title: 'Direct', isWelcome: true, goal: 'g', revision: 0 });
    expect(noteBlocks(fetched).map((b) => b.text)).toEqual(['Hello there.']);
    expect(() => getOwnedNote(t.ctx, bob.userId, row.id)).toThrow();
  });
});
