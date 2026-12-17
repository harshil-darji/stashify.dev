// S03 notes-sync: Yjs HTTP sync. Two writers on one note never lose each other's text.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { startTestServer, type TestClient, type TestServer } from '../helpers/server';
import { BLOCK_ID_ATTR, Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import type { NoteWithState } from '../../shared/api';
import type { SyncResponseExt } from '../../server/notes/sync';
import { deriveFromUpdate } from '../../server/notes/ytext';

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

/** A minimal stand-in for the browser's NoteDoc: a Y.Doc plus the server state vector it knows. */
class Writer {
  doc = new Y.Doc();
  serverSV: Uint8Array;
  constructor(public client: TestClient, public noteId: string, initial: string) {
    Y.applyUpdate(this.doc, unb64(initial), 'server');
    this.serverSV = Y.encodeStateVectorFromUpdate(unb64(initial));
  }
  get body() { return this.doc.getXmlFragment(Y_BODY_FIELD); }
  /** Append a paragraph with text, like the editor would. */
  addParagraph(text: string, id = crypto.randomUUID()) {
    const p = new Y.XmlElement('paragraph');
    this.doc.transact(() => {
      this.body.insert(this.body.length, [p]);
      p.setAttribute(BLOCK_ID_ATTR, id);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, text);
    });
  }
  firstText(): Y.XmlText {
    const p = this.body.get(0) as Y.XmlElement;
    return p.get(0) as Y.XmlText;
  }
  plain(): string {
    return deriveFromUpdate(Y.encodeStateAsUpdate(this.doc)).text;
  }
  async sync(): Promise<SyncResponseExt> {
    const sentSV = Y.encodeStateVector(this.doc);
    const res = await this.client.post<SyncResponseExt>(`/api/notes/${this.noteId}/sync`, {
      update: b64(Y.encodeStateAsUpdate(this.doc, this.serverSV)),
      stateVector: b64(sentSV),
    });
    if (res.status !== 200) throw new Error(`sync ${res.status} ${JSON.stringify(res.body)}`);
    if (res.body.update) Y.applyUpdate(this.doc, unb64(res.body.update), 'server');
    this.serverSV = res.body.stateVector ? unb64(res.body.stateVector) : sentSV;
    return res.body;
  }
}

describe('POST /api/notes/:id/sync', () => {
  let t: TestServer;
  let alice: TestClient;
  let bob: TestClient;

  beforeAll(async () => {
    t = await startTestServer();
    alice = await t.login('alice-sync@example.com');
    bob = await t.login('bob-sync@example.com');
  });
  afterAll(async () => { await t.close(); });

  const newNote = async (markdown = 'Shared start.') => {
    const res = await alice.post<NoteWithState>('/api/notes', { title: 'Sync me', markdown });
    expect(res.status).toBe(201);
    return res.body;
  };
  const stored = (id: string) => t.ctx.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as {
    ydoc: Uint8Array; body_text: string; title: string; revision: number; blocks_json: string; updated_at: number;
  };

  it('two clients editing the same note concurrently both keep their text', async () => {
    const { note, state } = await newNote();
    const a = new Writer(alice, note.id, state);
    const b = new Writer(alice, note.id, state); // second tab / device of the same writer
    // concurrent edits: both type into the same paragraph and both add paragraphs, offline from each other
    a.firstText().insert(0, 'Alpha ');
    b.firstText().insert(a.firstText().length - 'Alpha '.length, ' Beta');
    a.addParagraph('Paragraph from A.');
    b.addParagraph('Paragraph from B.');
    a.doc.getText(Y_TITLE_FIELD).insert(0, 'New ');

    await a.sync();
    await b.sync(); // b receives a's edits, server gets b's
    await a.sync(); // a receives b's

    for (const w of [a, b]) {
      const text = w.plain();
      expect(text).toContain('Alpha Shared start. Beta');
      expect(text).toContain('Paragraph from A.');
      expect(text).toContain('Paragraph from B.');
    }
    expect(a.plain()).toBe(b.plain());
    expect(Y.encodeStateVector(a.doc)).toEqual(Y.encodeStateVector(b.doc));

    // the server's stored doc and derived columns hold both edits
    const row = stored(note.id);
    const fromServer = deriveFromUpdate(row.ydoc);
    expect(fromServer.text).toBe(a.plain());
    expect(row.body_text).toBe(a.plain());
    expect(row.title).toBe('New Sync me');
    expect(JSON.parse(row.blocks_json).map((x: { text: string }) => x.text)).toEqual(fromServer.blocks.map((x) => x.text));

    // a fresh client (reload) sees everything
    const reload = await alice.get<NoteWithState>(`/api/notes/${note.id}`);
    expect(deriveFromUpdate(unb64(reload.body.state)).text).toBe(a.plain());
    expect(reload.body.note.title).toBe('New Sync me');

    // FTS follows
    const fts = t.ctx.db.prepare('SELECT title, body FROM notes_fts WHERE note_id = ?').all(note.id) as { title: string; body: string }[];
    expect(fts).toEqual([{ title: 'New Sync me', body: a.plain() }]);
  });

  it('many interleaved rounds from three writers converge without loss', async () => {
    const { note, state } = await newNote('');
    const ws = [0, 1, 2].map(() => new Writer(alice, note.id, state));
    const expected: string[] = [];
    for (let round = 0; round < 5; round++) {
      for (let i = 0; i < ws.length; i++) {
        const line = `w${i} r${round}`;
        ws[i].addParagraph(line);
        expected.push(line);
      }
      // sync in a rotating order, some writers skip rounds
      for (let i = 0; i < ws.length; i++) if ((round + i) % 2 === 0) await ws[(round + i) % ws.length].sync();
    }
    for (const w of ws) await w.sync();
    for (const w of ws) await w.sync();
    const final = ws[0].plain();
    for (const line of expected) expect(final).toContain(line);
    for (const w of ws) expect(w.plain()).toBe(final);
    expect(stored(note.id).body_text).toBe(final);
  });

  it('pull-only syncs return null and do not bump the revision', async () => {
    const { note, state } = await newNote();
    const a = new Writer(alice, note.id, state);
    const r1 = await a.sync();
    expect(r1.update).toBeNull();
    expect(r1.revision).toBe(0);
    a.addParagraph('Hello');
    const r2 = await a.sync();
    expect(r2.revision).toBe(1);
    const r3 = await a.sync();
    expect(r3.revision).toBe(1);
    expect(r3.note.revision).toBe(1);
  });

  it('stores deletion-only updates (the state vector does not change on delete)', async () => {
    const { note, state } = await newNote('Delete the middle word please.');
    const a = new Writer(alice, note.id, state);
    const text = a.firstText();
    const at = text.toString().indexOf('middle ');
    text.delete(at, 'middle '.length);
    const before = Y.encodeStateVector(a.doc);
    expect(before).toEqual(Y.encodeStateVectorFromUpdate(unb64(state)));
    const r = await a.sync();
    expect(r.revision).toBe(1);
    expect(stored(note.id).body_text).toBe('Delete the word please.');
    const other = new Writer(alice, note.id, (await alice.get<NoteWithState>(`/api/notes/${note.id}`)).body.state);
    expect(other.plain()).toBe('Delete the word please.');
  });

  it('keeps updates whose dependencies are missing and asks for them again via its state vector', async () => {
    const { note, state } = await newNote('Base.');
    const a = new Writer(alice, note.id, state);
    a.addParagraph('first');
    const afterFirst = Y.encodeStateVector(a.doc);
    a.addParagraph('second');
    // simulate a client that wrongly believes the server already has "first": send only "second"
    const onlySecond = Y.encodeStateAsUpdate(a.doc, afterFirst);
    const res = await alice.post<SyncResponseExt>(`/api/notes/${note.id}/sync`, {
      update: b64(onlySecond),
      stateVector: b64(Y.encodeStateVector(a.doc)),
    });
    expect(res.status).toBe(200);
    // the server's vector does not claim "first" or "second" yet
    const serverSV = Y.decodeStateVector(unb64(res.body.stateVector!));
    expect(serverSV.get(a.doc.clientID) ?? 0).toBeLessThan(Y.decodeStateVector(afterFirst).get(a.doc.clientID)!);
    // the next normal sync (diff against the server's real vector) fills the gap
    a.serverSV = unb64(res.body.stateVector!);
    await a.sync();
    expect(stored(note.id).body_text).toBe('Base.\n\nfirst\n\nsecond');
  });

  it('rejects junk with 400 and oversize docs with 413, keeping the stored doc', async () => {
    const { note, state } = await newNote('Safe text.');
    const sv = b64(Y.encodeStateVector(new Y.Doc()));
    expect((await alice.post(`/api/notes/${note.id}/sync`, { update: '%%%not base64', stateVector: sv })).status).toBe(400);
    expect((await alice.post(`/api/notes/${note.id}/sync`, { update: b64(new Uint8Array([9, 9, 9, 9, 9])), stateVector: sv })).status).toBe(400);
    expect((await alice.post(`/api/notes/${note.id}/sync`, { update: null, stateVector: 42 })).status).toBe(400);

    // the stored doc may not grow past 5 MB: a 3 MB edit is fine, a second one is refused
    const big = new Writer(alice, note.id, state);
    const threeMb = () => randomBytes(1.5 * 1024 * 1024).toString('hex');
    big.addParagraph(threeMb());
    const first = await alice.post(`/api/notes/${note.id}/sync`, {
      update: b64(Y.encodeStateAsUpdate(big.doc, big.serverSV)), stateVector: b64(Y.encodeStateVector(big.doc)),
    });
    expect(first.status).toBe(200);
    big.serverSV = unb64(first.body.stateVector);
    const revAfterFirst = stored(note.id).revision;
    const textAfterFirst = stored(note.id).body_text;
    big.addParagraph(threeMb());
    const second = await alice.post(`/api/notes/${note.id}/sync`, {
      update: b64(Y.encodeStateAsUpdate(big.doc, big.serverSV)), stateVector: b64(Y.encodeStateVector(big.doc)),
    });
    expect(second.status).toBe(413);
    expect(second.body.error).toBe('too_large');
    expect(stored(note.id).revision).toBe(revAfterFirst);
    expect(stored(note.id).body_text).toBe(textAfterFirst);

    // a body over the request limit is refused before it reaches the handler
    const whole = await alice.post(`/api/notes/${note.id}/sync`, {
      update: b64(Y.encodeStateAsUpdate(big.doc)), stateVector: b64(Y.encodeStateVector(big.doc)),
    });
    expect(whole.status).toBe(413);
  });

  it('never stores a junk update', async () => {
    const { note } = await newNote('Safe text.');
    const sv = b64(Y.encodeStateVector(new Y.Doc()));
    await alice.post(`/api/notes/${note.id}/sync`, { update: b64(new Uint8Array([1, 1, 1, 1, 1, 1])), stateVector: sv });
    expect(stored(note.id).body_text).toBe('Safe text.');
    expect(stored(note.id).revision).toBe(0);
  });

  it('is 404 for another user, for deleted notes and for unknown ids', async () => {
    const { note, state } = await newNote('Alice only.');
    const sv = b64(Y.encodeStateVector(new Y.Doc()));
    const intruder = new Writer(bob, note.id, state);
    intruder.addParagraph('Bob was here');
    const res = await bob.post(`/api/notes/${note.id}/sync`, {
      update: b64(Y.encodeStateAsUpdate(intruder.doc)),
      stateVector: sv,
    });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('Alice only');
    expect(stored(note.id).body_text).toBe('Alice only.');
    // a pull by Bob leaks nothing either
    expect((await bob.post(`/api/notes/${note.id}/sync`, { update: null, stateVector: sv })).status).toBe(404);

    expect((await alice.post('/api/notes/does-not-exist-123/sync', { update: null, stateVector: sv })).status).toBe(404);
    await alice.del(`/api/notes/${note.id}`);
    expect((await alice.post(`/api/notes/${note.id}/sync`, { update: null, stateVector: sv })).status).toBe(404);
  });

  it('a stale offline client merges back in after others moved on', async () => {
    const { note, state } = await newNote('Start.');
    const online = new Writer(alice, note.id, state);
    const offline = new Writer(alice, note.id, state);
    for (let i = 0; i < 3; i++) { online.addParagraph(`online ${i}`); await online.sync(); }
    offline.firstText().insert(offline.firstText().length, ' Offline addition.');
    offline.addParagraph('written on the train');
    await offline.sync();
    await online.sync();
    const text = online.plain();
    expect(text).toContain('Start. Offline addition.');
    expect(text).toContain('written on the train');
    for (let i = 0; i < 3; i++) expect(text).toContain(`online ${i}`);
    expect(offline.plain()).toBe(text);
  });
});
