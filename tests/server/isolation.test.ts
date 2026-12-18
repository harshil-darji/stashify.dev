// OWNER: S20 e2e-harness. Cross-user isolation across every id-taking route (PLAN.md §2, §13.8).
//
// Alice's data is seeded straight into the DB (folders, notes with a real Yjs doc, a deleted
// note, a thread with messages, chat, a persona with a version, memory, a share, an image),
// so this test does not depend on any other slice's create endpoints. Then Bob, signed in,
// aims every route at Alice's ids and must get 404 (never 403, never data). Lists and search
// must not leak Alice's marker. Client-chosen ids that collide with Alice's must not overwrite
// her rows. Finally Alice's rows must be byte-for-byte unchanged, and Alice herself must be
// able to use the same routes (so a 404 is not just "the route is missing").
//
// A route that is not mounted yet (the server's fallback "No such route.") is skipped with a
// note, so the test can run while slices land. ISOLATION_STRICT=1 turns those into failures.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { ROUTES } from '../../shared/api';
import { BLOCK_ID_ATTR, Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import { MOCK_FACTS } from '../../shared/ai';

const STRICT = process.env.ISOLATION_STRICT === '1';
/** One lowercase word (FTS-friendly) that appears in every piece of Alice's text. */
const MARK = `zqalice${randomBytes(6).toString('hex')}`;
const FACT = MOCK_FACTS[0].example;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64');
const id = (): string => randomUUID();

function makeDoc(title: string, paragraphs: { blockId: string; text: string }[]): Y.Doc {
  const doc = new Y.Doc();
  doc.getText(Y_TITLE_FIELD).insert(0, title);
  const frag = doc.getXmlFragment(Y_BODY_FIELD);
  for (const p of paragraphs) {
    const el = new Y.XmlElement('paragraph');
    frag.insert(frag.length, [el]);
    el.setAttribute(BLOCK_ID_ATTR, p.blockId);
    el.insert(0, [new Y.XmlText(p.text)]);
  }
  return doc;
}

interface Seed {
  aliceEmail: string;
  folder: string;
  note: string;
  deletedNote: string;
  thought: string;
  aiMessage: string;
  chatMessage: string;
  persona: string;
  personaV1: string;
  memory: string;
  share: string;
  asset: string;
  noteState: Uint8Array;
  // Bob's own things, for "mix my id with hers" attacks.
  bobNote: string;
  bobThought: string;
  bobShare: string;
}

let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let s: Seed;
const unmounted: string[] = [];
/** Alice's rows right after seeding. */
let before = '';

function seedAlice(ctx: TestServer['ctx'], aliceId: string, bobId: string, dataDir: string): Seed {
  const db = ctx.db;
  const now = Date.now();
  const folder = id();
  const note = id();
  const deletedNote = id();
  const thought = id();
  const userMsg = id();
  const aiMessage = id();
  const chatMessage = id();
  const persona = id();
  const personaV1 = id();
  const memory = id();
  const share = randomBytes(24).toString('base64url');
  const asset = id();
  const bobNote = id();
  const bobThought = id();
  const bobShare = randomBytes(24).toString('base64url');

  const title = `Private plans ${MARK}`;
  const paras = [
    { blockId: 'blk-alice-1', text: `Only Alice should read this ${MARK}.` },
    { blockId: 'blk-alice-2', text: FACT },
  ];
  const doc = makeDoc(title, paras);
  const noteState = Y.encodeStateAsUpdate(doc);
  const bodyText = paras.map((p) => p.text).join('\n\n');
  const blocks = JSON.stringify(paras.map((p) => ({ blockId: p.blockId, type: 'paragraph', text: p.text })));

  db.prepare('INSERT INTO folders (id, user_id, name, sort_order, created_at) VALUES (?, ?, ?, 0, ?)').run(folder, aliceId, `Folder ${MARK}`, now);
  const insNote = db.prepare(
    `INSERT INTO notes (id, user_id, folder_id, title, ydoc, body_text, blocks_json, revision, goal, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  );
  insNote.run(note, aliceId, folder, title, noteState, bodyText, blocks, `Goal ${MARK}`, now, now, null);
  insNote.run(deletedNote, aliceId, null, `Deleted ${MARK}`, makeDocState(`Deleted ${MARK}`, `Gone ${MARK}`), `Gone ${MARK}`, '[]', '', now, now, now);
  db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(note, aliceId, title, bodyText);

  db.prepare(
    `INSERT INTO thoughts (id, user_id, note_id, kind, status, pinned, origin, quote, block_id, occurrence, created_at, updated_at)
     VALUES (?, ?, ?, 'question', 'open', 0, 'read', ?, 'blk-alice-2', 0, ?, ?)`,
  ).run(thought, aliceId, note, FACT, now, now);
  const insMsg = db.prepare('INSERT INTO thought_messages (id, thought_id, user_id, author, text, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insMsg.run(aiMessage, thought, aliceId, 'ai', `Are you sure? ${MARK}`, now);
  insMsg.run(userMsg, thought, aliceId, 'user', `My reply ${MARK}`, now + 1);
  db.prepare('INSERT INTO chat_messages (id, note_id, user_id, author, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(chatMessage, note, aliceId, 'user', `Chat ${MARK}`, now);

  db.prepare('INSERT INTO personas (id, owner_id, builtin_key, current_version_id, archived, created_at) VALUES (?, ?, NULL, ?, 0, ?)').run(persona, aliceId, personaV1, now);
  db.prepare(
    `INSERT INTO persona_versions (id, persona_id, version, name, tagline, approach, eagerness, created_at)
     VALUES (?, ?, 1, ?, ?, ?, 'balanced', ?)`,
  ).run(personaV1, persona, `Reviewer ${MARK}`, `Tagline ${MARK}`, `Approach ${MARK}`, now);
  db.prepare('INSERT INTO memories (id, user_id, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(memory, aliceId, `Alice teaches ${MARK}`, 'user', now, now);
  db.prepare('INSERT INTO shares (token, note_id, user_id, with_thoughts, created_at) VALUES (?, ?, ?, 1, ?)').run(share, note, aliceId, now);

  const fileId = id();
  mkdirSync(join(dataDir, 'assets', aliceId), { recursive: true });
  writeFileSync(join(dataDir, 'assets', aliceId, fileId), PNG);
  db.prepare('INSERT INTO assets (id, user_id, note_id, mime, bytes, sha256, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    asset, aliceId, note, 'image/png', PNG.length, createHash('sha256').update(PNG).digest('hex'), `${aliceId}/${fileId}`, now,
  );

  // Bob's own note, thread and share.
  const bobDoc = makeDoc('Bob note', [{ blockId: 'blk-bob-1', text: 'Bob writes here.' }]);
  insNote.run(bobNote, bobId, null, 'Bob note', Y.encodeStateAsUpdate(bobDoc), 'Bob writes here.', JSON.stringify([{ blockId: 'blk-bob-1', type: 'paragraph', text: 'Bob writes here.' }]), '', now, now, null);
  db.prepare(
    `INSERT INTO thoughts (id, user_id, note_id, kind, status, pinned, origin, quote, block_id, occurrence, created_at, updated_at)
     VALUES (?, ?, ?, 'question', 'open', 0, 'ask', 'Bob writes here.', 'blk-bob-1', 0, ?, ?)`,
  ).run(bobThought, bobId, bobNote, now, now);
  insMsg.run(id(), bobThought, bobId, 'ai', 'Why here?', now);
  db.prepare('INSERT INTO shares (token, note_id, user_id, with_thoughts, created_at) VALUES (?, ?, ?, 0, ?)').run(bobShare, bobNote, bobId, now);

  return {
    aliceEmail: '', folder, note, deletedNote, thought, aiMessage, chatMessage, persona, personaV1, memory, share, asset, noteState,
    bobNote, bobThought, bobShare,
  };
}

function makeDocState(title: string, text: string): Uint8Array {
  return Y.encodeStateAsUpdate(makeDoc(title, [{ blockId: 'blk-del-1', text }]));
}

/** Everything Alice owns, plus anything anyone attached to her ids, in comparable form. */
function snapshot(aliceId: string): string {
  const db = t.ctx.db;
  const all = (sql: string, ...args: (string | number)[]) =>
    (db.prepare(sql).all(...args) as Record<string, unknown>[]).map((row) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? b64(v) : v])),
    );
  return JSON.stringify({
    user: all('SELECT id, email, display_name, prefs_json, onboarded, welcomed FROM users WHERE id = ?', aliceId),
    folders: all('SELECT * FROM folders WHERE user_id = ? ORDER BY id', aliceId),
    notes: all('SELECT * FROM notes WHERE user_id = ? ORDER BY id', aliceId),
    notesInHerFolder: all('SELECT id, user_id FROM notes WHERE folder_id = ? ORDER BY id', s.folder),
    rowsOnHerNotes: {
      thoughts: all('SELECT * FROM thoughts WHERE note_id IN (?, ?) ORDER BY id', s.note, s.deletedNote),
      chat: all('SELECT * FROM chat_messages WHERE note_id IN (?, ?) ORDER BY id', s.note, s.deletedNote),
      shares: all('SELECT * FROM shares WHERE note_id IN (?, ?) ORDER BY token', s.note, s.deletedNote),
      assets: all('SELECT * FROM assets WHERE note_id IN (?, ?) ORDER BY id', s.note, s.deletedNote),
    },
    thoughtMessages: all('SELECT * FROM thought_messages WHERE thought_id = ? OR user_id = ? ORDER BY id', s.thought, aliceId),
    chatById: all('SELECT * FROM chat_messages WHERE id = ?', s.chatMessage),
    thoughtById: all('SELECT * FROM thoughts WHERE id = ?', s.thought),
    personas: all('SELECT * FROM personas WHERE owner_id = ? ORDER BY id', aliceId),
    personaVersions: all('SELECT * FROM persona_versions WHERE persona_id = ? ORDER BY id', s.persona),
    memories: all('SELECT * FROM memories WHERE user_id = ? ORDER BY id', aliceId),
    shares: all('SELECT * FROM shares WHERE user_id = ? ORDER BY token', aliceId),
    assets: all('SELECT * FROM assets WHERE user_id = ? ORDER BY id', aliceId),
    fts: all('SELECT note_id, user_id, title, body FROM notes_fts WHERE user_id = ? ORDER BY note_id', aliceId),
  });
}

// ---------------------------------------------------------------------------------------
// The probe matrix. `route` names the ROUTES key a probe covers (checked for completeness).

type RouteKey = keyof typeof ROUTES;
interface Probe {
  route: RouteKey;
  name: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: () => string;
  body?: () => unknown;
  /** Raw body with its own content type (assets). */
  raw?: () => { type: string; data: Buffer };
  /** What Bob must get. 'not-found' (default) = 404; 'ok' = 2xx with no leak (lists);
   *  'safe' = any non-5xx status, no leak, Alice untouched (id collisions). */
  expect?: 'not-found' | 'ok' | 'safe';
  /** Extra assertion on Bob's response. */
  check?: (status: number, body: any) => void;
}

const reqId = () => `req-${randomBytes(6).toString('hex')}`;
const aiBase = (noteId: () => string) => ({ noteId: noteId(), requestId: reqId(), title: 'x', noteText: FACT, timeZone: 'UTC' });

function emptyStateVector(): string {
  return b64(Y.encodeStateVector(new Y.Doc()));
}

/** An update that would append Bob's text to Alice's doc, if a server ever accepted it. */
function bobsTamperUpdate(): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, s.noteState);
  const before = Y.encodeStateVector(doc);
  const frag = doc.getXmlFragment(Y_BODY_FIELD);
  const el = new Y.XmlElement('paragraph');
  frag.insert(frag.length, [el]);
  el.setAttribute(BLOCK_ID_ATTR, 'blk-bob-tamper');
  el.insert(0, [new Y.XmlText('Bob was here.')]);
  return b64(Y.encodeStateAsUpdate(doc, before));
}

const probes: Probe[] = [
  // notes
  { route: 'note', name: 'GET note', method: 'GET', path: () => ROUTES.note(s.note) },
  { route: 'note', name: 'PATCH note meta', method: 'PATCH', path: () => ROUTES.note(s.note), body: () => ({ goal: 'hijacked', readMode: 'ask' }) },
  { route: 'note', name: 'PATCH her deleted note', method: 'PATCH', path: () => ROUTES.note(s.deletedNote), body: () => ({ folderId: null }) },
  { route: 'note', name: 'DELETE note', method: 'DELETE', path: () => ROUTES.note(s.note) },
  { route: 'noteRestore', name: 'POST restore of her deleted note', method: 'POST', path: () => ROUTES.noteRestore(s.deletedNote), body: () => ({}) },
  { route: 'noteRestore', name: 'POST restore of her live note', method: 'POST', path: () => ROUTES.noteRestore(s.note), body: () => ({}) },
  { route: 'noteDuplicate', name: 'POST duplicate', method: 'POST', path: () => ROUTES.noteDuplicate(s.note), body: () => ({}) },
  { route: 'noteSync', name: 'POST sync (pull)', method: 'POST', path: () => ROUTES.noteSync(s.note), body: () => ({ update: null, stateVector: emptyStateVector() }) },
  { route: 'noteSync', name: 'POST sync (push a tampering update)', method: 'POST', path: () => ROUTES.noteSync(s.note), body: () => ({ update: bobsTamperUpdate(), stateVector: emptyStateVector() }) },
  { route: 'noteText', name: 'GET text', method: 'GET', path: () => ROUTES.noteText(s.note) },
  { route: 'noteText', name: 'GET text of her deleted note', method: 'GET', path: () => ROUTES.noteText(s.deletedNote) },
  // thoughts
  { route: 'noteThoughts', name: 'GET thoughts of her note', method: 'GET', path: () => ROUTES.noteThoughts(s.note) },
  { route: 'noteThoughtsStatus', name: 'POST dismiss all on her note', method: 'POST', path: () => ROUTES.noteThoughtsStatus(s.note), body: () => ({ ids: [s.thought], status: 'dismissed' }) },
  { route: 'noteThoughtsStatus', name: 'POST dismiss all on my note with her thread id', method: 'POST', expect: 'ok', path: () => ROUTES.noteThoughtsStatus(s.bobNote), body: () => ({ ids: [s.thought], status: 'dismissed' }), check: (_st, j) => expect(j?.thoughts).toEqual([]) },
  { route: 'thought', name: 'PATCH thought', method: 'PATCH', path: () => ROUTES.thought(s.thought), body: () => ({ status: 'dismissed', pinned: true }) },
  { route: 'thought', name: 'DELETE thought', method: 'DELETE', path: () => ROUTES.thought(s.thought) },
  { route: 'thoughtToNote', name: 'POST thought to-note', method: 'POST', path: () => ROUTES.thoughtToNote(s.thought), body: () => ({}) },
  // AI tasks aimed at her note or her thread
  { route: 'ai', name: 'AI read on her note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'read', targets: [{ blockId: 'blk-alice-2', text: FACT }] }) },
  { route: 'ai', name: 'AI ask on her note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'ask', quote: FACT, blockId: 'blk-alice-2', thoughtId: id() }) },
  { route: 'ai', name: 'AI answer on her note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'answer', invocation: 'Hey, why?', blockId: 'blk-alice-2', thoughtId: id() }) },
  { route: 'ai', name: 'AI visualize on her note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'visualize', quote: FACT, blockId: 'blk-alice-2', thoughtId: id() }) },
  { route: 'ai', name: 'AI reply on her thread via her note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'reply', thoughtId: s.thought, messageId: id(), message: 'thanks, got it' }) },
  { route: 'ai', name: 'AI reply on her thread via my note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.bobNote), task: 'reply', thoughtId: s.thought, messageId: id(), message: 'thanks, got it' }) },
  { route: 'ai', name: 'AI draw on her thread via my note', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.bobNote), task: 'draw', thoughtId: s.thought, brief: 'x' }) },
  { route: 'ai', name: 'AI reply streamed on her thread', method: 'POST', path: () => ROUTES.ai, body: () => ({ ...aiBase(() => s.note), task: 'reply', thoughtId: s.thought, messageId: id(), message: 'more', stream: true }) },
  { route: 'ai', name: 'AI ask on my note reusing her thought id', method: 'POST', path: () => ROUTES.ai, expect: 'safe', body: () => ({ ...aiBase(() => s.bobNote), noteText: 'Bob writes here.', task: 'ask', quote: 'Bob writes here.', blockId: 'blk-bob-1', thoughtId: s.thought }) },
  { route: 'ai', name: 'AI reply on my thread reusing her message id', method: 'POST', path: () => ROUTES.ai, expect: 'safe', body: () => ({ ...aiBase(() => s.bobNote), noteText: 'Bob writes here.', task: 'reply', thoughtId: s.bobThought, messageId: s.aiMessage, message: 'ok' }) },
  // chat
  { route: 'noteChat', name: 'GET chat history', method: 'GET', path: () => ROUTES.noteChat(s.note) },
  { route: 'noteChat', name: 'POST chat', method: 'POST', path: () => ROUTES.noteChat(s.note), body: () => ({ id: id(), text: 'find the error', noteText: FACT, title: 'x' }) },
  { route: 'noteChat', name: 'DELETE chat', method: 'DELETE', path: () => ROUTES.noteChat(s.note) },
  { route: 'noteChat', name: 'POST chat on my note reusing her message id', method: 'POST', expect: 'safe', path: () => ROUTES.noteChat(s.bobNote), body: () => ({ id: s.chatMessage, text: 'hello', noteText: 'Bob writes here.', title: 'Bob note' }) },
  // share
  { route: 'noteShare', name: 'GET share', method: 'GET', path: () => ROUTES.noteShare(s.note) },
  { route: 'noteShare', name: 'POST share', method: 'POST', path: () => ROUTES.noteShare(s.note), body: () => ({ withThoughts: true }) },
  { route: 'noteShare', name: 'DELETE share', method: 'DELETE', path: () => ROUTES.noteShare(s.note) },
  // assets
  { route: 'asset', name: 'GET her asset', method: 'GET', path: () => ROUTES.asset(s.asset) },
  { route: 'asset', name: 'GET her asset with my share token', method: 'GET', path: () => `${ROUTES.asset(s.asset)}?share=${s.bobShare}` },
  { route: 'assets', name: 'POST asset into her note', method: 'POST', path: () => `${ROUTES.assets}?noteId=${s.note}`, raw: () => ({ type: 'image/png', data: PNG }) },
  // personas
  { route: 'persona', name: 'PUT persona (new version)', method: 'PUT', path: () => ROUTES.persona(s.persona), body: () => ({ name: 'Mine now', tagline: 't', approach: 'a', eagerness: 'eager' }) },
  { route: 'persona', name: 'DELETE (archive) persona', method: 'DELETE', path: () => ROUTES.persona(s.persona) },
  { route: 'personaVersions', name: 'GET persona versions', method: 'GET', path: () => ROUTES.personaVersions(s.persona) },
  { route: 'personaRestore', name: 'POST persona restore', method: 'POST', path: () => ROUTES.personaRestore(s.persona), body: () => ({ versionId: s.personaV1 }) },
  // memory
  { route: 'memoryItem', name: 'PATCH memory', method: 'PATCH', path: () => ROUTES.memoryItem(s.memory), body: () => ({ text: 'overwritten' }) },
  { route: 'memoryItem', name: 'DELETE memory', method: 'DELETE', path: () => ROUTES.memoryItem(s.memory) },
  // folders
  { route: 'folder', name: 'PATCH folder', method: 'PATCH', path: () => ROUTES.folder(s.folder), body: () => ({ name: 'Taken' }) },
  { route: 'folder', name: 'DELETE folder', method: 'DELETE', path: () => ROUTES.folder(s.folder) },
  // her ids inside my own requests
  {
    route: 'notes', name: 'POST note into her folder', method: 'POST', expect: 'safe', path: () => ROUTES.notes, body: () => ({ title: 'Sneaky', folderId: s.folder }),
    check: (status, body) => { if (status < 300) expect(body?.note?.folderId).not.toBe(s.folder); },
  },
  {
    route: 'notes', name: 'POST note reusing her note id', method: 'POST', expect: 'safe', path: () => ROUTES.notes, body: () => ({ id: s.note, title: 'Collide' }),
    check: (status, body) => { if (status < 300) expect(body?.note?.id).not.toBe(s.note); },
  },
  {
    route: 'note', name: 'PATCH my note into her folder', method: 'PATCH', expect: 'safe', path: () => ROUTES.note(s.bobNote), body: () => ({ folderId: s.folder }),
    check: (status, body) => { if (status < 300) expect(body?.note?.folderId).not.toBe(s.folder); },
  },
  {
    route: 'note', name: 'PATCH my note to her persona', method: 'PATCH', expect: 'safe', path: () => ROUTES.note(s.bobNote), body: () => ({ personaId: s.persona }),
    check: (status, body) => { if (status < 300) expect(body?.note?.personaId).not.toBe(s.persona); },
  },
  // lists and search must not leak
  { route: 'notes', name: 'GET my notes', method: 'GET', expect: 'ok', path: () => ROUTES.notes },
  { route: 'notes', name: 'GET my notes filtered by her folder', method: 'GET', expect: 'ok', path: () => `${ROUTES.notes}?folderId=${s.folder}` },
  { route: 'notes', name: 'GET my notes matching her marker', method: 'GET', expect: 'ok', path: () => `${ROUTES.notes}?q=${MARK}` },
  { route: 'folders', name: 'GET my folders', method: 'GET', expect: 'ok', path: () => ROUTES.folders },
  { route: 'memory', name: 'GET my memory', method: 'GET', expect: 'ok', path: () => ROUTES.memory },
  { route: 'personas', name: 'GET my personas', method: 'GET', expect: 'ok', path: () => ROUTES.personas },
  { route: 'search', name: 'search for her marker', method: 'GET', expect: 'ok', path: () => `${ROUTES.search}?q=${MARK}` },
  { route: 'settings', name: 'GET my settings', method: 'GET', expect: 'ok', path: () => ROUTES.settings },
  { route: 'noteThoughts', name: 'GET thoughts of my note', method: 'GET', expect: 'ok', path: () => ROUTES.noteThoughts(s.bobNote) },
];

/** Routes that take an id but are public by design (anyone with the token may read). */
const PUBLIC_BY_DESIGN: RouteKey[] = ['publicShare'];

async function send(c: TestClient, p: Probe): Promise<{ status: number; text: string; json: any }> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (p.raw) {
    const r = p.raw();
    headers['content-type'] = r.type;
    body = new Uint8Array(r.data);
  } else if (p.method !== 'GET' && p.method !== 'DELETE') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(p.body ? p.body() : {});
  }
  const res = await c.fetch(p.path(), { method: p.method, headers, body });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* SSE, bytes or HTML */ }
  return { status: res.status, text, json };
}

const isUnmounted = (r: { status: number; json: any }) => r.status === 404 && r.json?.message === 'No such route.';

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-isolation@example.com', 'Alice');
  bob = await t.login('bob-isolation@example.com', 'Bob');
  s = seedAlice(t.ctx, alice.userId, bob.userId, t.config.dataDir);
  s.aliceEmail = 'alice-isolation@example.com';
  before = snapshot(alice.userId);
});

afterAll(async () => {
  if (unmounted.length) console.warn(`[isolation] not mounted yet, skipped: ${unmounted.join('; ')}`);
  await t?.close();
});

describe('cross-user isolation', () => {

  it('covers every id-taking route in ROUTES', () => {
    const idRoutes = (Object.keys(ROUTES) as RouteKey[]).filter((k) => typeof ROUTES[k] === 'function' && !PUBLIC_BY_DESIGN.includes(k));
    const covered = new Set(probes.map((p) => p.route));
    expect(idRoutes.filter((k) => !covered.has(k))).toEqual([]);
    for (const k of ['ai', 'assets', 'notes'] as RouteKey[]) expect(covered.has(k)).toBe(true);
  });

  describe.each(probes.map((p) => [p.name, p] as const))('Bob: %s', (_name, p) => {
    it(`${p.method} ${p.route} → ${p.expect ?? 'not-found'}`, async (tc) => {
      const r = await send(bob, p);
      if (isUnmounted(r)) {
        unmounted.push(`${p.method} ${p.name}`);
        if (STRICT) throw new Error(`route not mounted: ${p.method} ${p.path()}`);
        tc.skip();
        return;
      }
      const why = `${p.method} ${p.path()} → ${r.status} ${r.text.slice(0, 200)}`;
      expect(r.text, `leaked Alice's data: ${why}`).not.toContain(MARK);
      switch (p.expect ?? 'not-found') {
        case 'not-found':
          expect(r.status, why).toBe(404);
          expect(r.json?.error, why).toBe('not_found');
          break;
        case 'ok':
          expect(r.status, why).toBeGreaterThanOrEqual(200);
          expect(r.status, why).toBeLessThan(300);
          break;
        case 'safe':
          expect(r.status, why).toBeLessThan(500);
          break;
      }
      p.check?.(r.status, r.json);
    });
  });

  it("Bob's account deletion with Alice's email deletes nobody else", async () => {
    const r = await bob.post('/api/settings/delete-account', { email: s.aliceEmail });
    expect(r.status).not.toBe(200);
    expect(t.ctx.db.prepare('SELECT id FROM users WHERE id = ?').get(alice.userId)).toBeTruthy();
  });

  it("Alice's data is unchanged after every probe", () => {
    expect(snapshot(alice.userId)).toBe(before);
  });

  it('anonymous requests to private id routes are refused', async () => {
    for (const p of probes.filter((x) => (x.expect ?? 'not-found') === 'not-found')) {
      const r = await send(t.anon, p);
      if (isUnmounted(r)) continue; // unmounted routes still fall behind requireUser → 401
      expect([401, 404], `${p.method} ${p.path()} → ${r.status}`).toContain(r.status);
      expect(r.text).not.toContain(MARK);
    }
  });

  // Positive controls: the same ids work for their owner, so Bob's 404s are real refusals.
  describe('Alice can use her own ids', () => {
    const own: { name: string; run: () => Promise<{ status: number; body: any }>; check?: (b: any) => void }[] = [
      { name: 'GET note', run: () => alice.get(ROUTES.note(s.note)), check: (b) => expect(b.note.id).toBe(s.note) },
      { name: 'GET text', run: () => alice.get(ROUTES.noteText(s.note)), check: (b) => expect(b.text).toContain(MARK) },
      { name: 'POST sync (pull)', run: () => alice.post(ROUTES.noteSync(s.note), { update: null, stateVector: emptyStateVector() }) },
      { name: 'GET thoughts', run: () => alice.get(ROUTES.noteThoughts(s.note)), check: (b) => expect(b.thoughts.map((x: any) => x.id)).toContain(s.thought) },
      { name: 'PATCH thought', run: () => alice.patch(ROUTES.thought(s.thought), { pinned: true }) },
      { name: 'GET chat', run: () => alice.get(ROUTES.noteChat(s.note)), check: (b) => expect(b.messages.map((x: any) => x.id)).toContain(s.chatMessage) },
      { name: 'GET share', run: () => alice.get(ROUTES.noteShare(s.note)), check: (b) => expect(b.share?.token).toBe(s.share) },
      { name: 'GET asset', run: () => alice.get(ROUTES.asset(s.asset)) },
      { name: 'GET persona versions', run: () => alice.get(ROUTES.personaVersions(s.persona)), check: (b) => expect(b.versions.map((v: any) => v.id)).toContain(s.personaV1) },
      { name: 'PATCH memory', run: () => alice.patch(ROUTES.memoryItem(s.memory), { text: `Alice teaches ${MARK} still` }) },
      { name: 'PATCH folder', run: () => alice.patch(ROUTES.folder(s.folder), { name: `Folder ${MARK} renamed` }) },
      { name: 'PATCH note', run: () => alice.patch(ROUTES.note(s.note), { goal: `Goal ${MARK} kept` }) },
      { name: 'GET notes lists her note', run: () => alice.get(ROUTES.notes), check: (b) => expect(b.notes.map((n: any) => n.id)).toContain(s.note) },
    ];
    for (const o of own) {
      it(o.name, async (tc) => {
        const r = await o.run();
        if (r.status === 404 && r.body?.message === 'No such route.') {
          unmounted.push(`Alice ${o.name}`);
          if (STRICT) throw new Error(`route not mounted: Alice ${o.name}`);
          tc.skip();
          return;
        }
        expect(r.status, `${o.name}: ${JSON.stringify(r.body).slice(0, 200)}`).toBeGreaterThanOrEqual(200);
        expect(r.status, `${o.name}: ${JSON.stringify(r.body).slice(0, 200)}`).toBeLessThan(300);
        o.check?.(r.body);
      });
    }
  });
});
