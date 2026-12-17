// OWNER: S12 personas. Versioning, built-ins, limits, archive, duplicate and per-user isolation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { resolvePersona, seedBuiltinPersonas } from '../../server/personas/resolve';
import { BUILTIN_PERSONAS, DEFAULT_PERSONA_KEY, builtinPersonaId } from '../../server/personas/builtins';
import type { Persona, PersonaVersion } from '../../shared/types';

const DEFAULT_ID = builtinPersonaId(DEFAULT_PERSONA_KEY);

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Desk editor',
  tagline: 'Looks for loose ends.',
  approach: 'Ask about the weakest link in each paragraph.',
  eagerness: 'balanced',
  ...over,
});

let t: TestServer;
let alice: TestClient;
let bob: TestClient;

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-personas@example.com', 'Alice');
  bob = await t.login('bob-personas@example.com', 'Bob');
});
afterAll(async () => { await t.close(); });

async function create(c: TestClient, over: Record<string, unknown> = {}): Promise<Persona> {
  const res = await c.post<{ persona: Persona }>('/api/personas', input(over));
  expect(res.status).toBe(201);
  return res.body.persona;
}

describe('built-ins', () => {
  it('are seeded once, read-only, listed first in their defined order', async () => {
    seedBuiltinPersonas(t.ctx);
    seedBuiltinPersonas(t.ctx); // idempotent
    const res = await alice.get<{ personas: Persona[] }>('/api/personas');
    expect(res.status).toBe(200);
    const builtins = res.body.personas.filter((p) => p.builtin);
    expect(builtins.map((p) => p.id)).toEqual(BUILTIN_PERSONAS.map((b) => builtinPersonaId(b.key)));
    for (const p of builtins) {
      expect(p.ownerId).toBeNull();
      expect(p.current.version).toBe(1);
      expect(p.current.name.length).toBeLessThanOrEqual(60);
      expect(p.current.tagline.length).toBeLessThanOrEqual(140);
      expect(p.current.approach.length).toBeGreaterThan(0);
    }
    const count = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM persona_versions WHERE persona_id = ?').get(DEFAULT_ID) as { n: number };
    expect(Number(count.n)).toBe(1);
  });

  it('changed built-in copy is seeded as a new version, keeping the old one', async () => {
    const id = builtinPersonaId('listener');
    // Simulate an older install whose copy differs from today's.
    t.ctx.db.prepare("UPDATE persona_versions SET approach = 'old copy' WHERE persona_id = ? AND version = 1").run(id);
    seedBuiltinPersonas(t.ctx);
    const res = await alice.get<{ versions: PersonaVersion[] }>(`/api/personas/${id}/versions`);
    expect(res.body.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(res.body.versions[1].approach).toBe('old copy');
    expect(res.body.versions[0].approach).toBe(BUILTIN_PERSONAS.find((b) => b.key === 'listener')!.approach);
    seedBuiltinPersonas(t.ctx);
    expect((await alice.get<{ versions: PersonaVersion[] }>(`/api/personas/${id}/versions`)).body.versions).toHaveLength(2);
  });

  it('cannot be edited, archived or restored (404), but can be read and duplicated', async () => {
    expect((await alice.put(`/api/personas/${DEFAULT_ID}`, input())).status).toBe(404);
    expect((await alice.del(`/api/personas/${DEFAULT_ID}`)).status).toBe(404);
    const versions = await alice.get<{ versions: PersonaVersion[] }>(`/api/personas/${DEFAULT_ID}/versions`);
    expect(versions.status).toBe(200);
    expect((await alice.post(`/api/personas/${DEFAULT_ID}/restore`, { versionId: versions.body.versions[0].id })).status).toBe(404);

    const dup = await alice.post<{ persona: Persona }>(`/api/personas/${DEFAULT_ID}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.persona.builtin).toBe(false);
    expect(dup.body.persona.ownerId).toBe(alice.userId);
    expect(dup.body.persona.current.version).toBe(1);
    expect(dup.body.persona.current.name).toMatch(/\(copy\)$/);
    expect(dup.body.persona.current.approach).toBe(versions.body.versions[0].approach);
    // The duplicate is editable.
    expect((await alice.put(`/api/personas/${dup.body.persona.id}`, input({ name: 'My reader' }))).status).toBe(200);
  });
});

describe('versioning', () => {
  it('create gives v1; edit gives v2 and keeps v1; restore v1 gives v3 equal to v1', async () => {
    const p = await create(alice, { name: 'Versioned', eagerness: 'reserved' });
    expect(p.current.version).toBe(1);
    const v1 = p.current;

    const edited = await alice.put<{ persona: Persona }>(`/api/personas/${p.id}`, input({ name: 'Versioned two', approach: 'Different approach.', eagerness: 'eager' }));
    expect(edited.status).toBe(200);
    expect(edited.body.persona.current.version).toBe(2);
    expect(edited.body.persona.current.eagerness).toBe('eager');
    expect(edited.body.persona.id).toBe(p.id);

    const hist = await alice.get<{ versions: PersonaVersion[] }>(`/api/personas/${p.id}/versions`);
    expect(hist.body.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(hist.body.versions[1]).toEqual(v1); // v1 untouched

    const restored = await alice.post<{ persona: Persona }>(`/api/personas/${p.id}/restore`, { versionId: v1.id });
    expect(restored.status).toBe(200);
    const v3 = restored.body.persona.current;
    expect(v3.version).toBe(3);
    expect(v3.id).not.toBe(v1.id);
    const pick = (v: PersonaVersion) => ({ name: v.name, tagline: v.tagline, approach: v.approach, eagerness: v.eagerness, defaultVoice: v.defaultVoice });
    expect(pick(v3)).toEqual(pick(v1));

    const after = await alice.get<{ versions: PersonaVersion[] }>(`/api/personas/${p.id}/versions`);
    expect(after.body.versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it('an edit identical to the current version does not add an empty version', async () => {
    const p = await create(alice, { name: 'Same' });
    const again = await alice.put<{ persona: Persona }>(`/api/personas/${p.id}`, input({ name: '  Same  ' }));
    expect(again.body.persona.current.version).toBe(1);
  });

  it('restoring a version from another persona is 404', async () => {
    const a = await create(alice, { name: 'A' });
    const b = await create(alice, { name: 'B' });
    expect((await alice.post(`/api/personas/${a.id}/restore`, { versionId: b.current.id })).status).toBe(404);
    expect((await alice.post(`/api/personas/${a.id}/restore`, {})).status).toBe(400);
  });

  it('old versions stay readable by id, which is what threads record', async () => {
    const p = await create(alice, { name: 'Thread writer' });
    const v1 = p.current;
    const noteId = insertNoteRow(t.ctx, alice.userId, { title: 'With a thread' });
    const now = Date.now();
    t.ctx.db.prepare(
      `INSERT INTO thoughts (id, user_id, note_id, kind, origin, quote, persona_id, persona_version_id, created_at, updated_at)
       VALUES (?, ?, ?, 'question', 'read', 'A sentence.', ?, ?, ?, ?)`,
    ).run('thought-personas-1', alice.userId, noteId, p.id, v1.id, now, now);

    await alice.put(`/api/personas/${p.id}`, input({ name: 'Thread writer, revised' }));
    expect((await alice.del(`/api/personas/${p.id}`)).status).toBe(200);

    const row = t.ctx.db.prepare('SELECT persona_version_id FROM thoughts WHERE id = ?').get('thought-personas-1') as { persona_version_id: string };
    expect(row.persona_version_id).toBe(v1.id);
    const read = await alice.get<{ version: PersonaVersion }>(`/api/persona-versions/${v1.id}`);
    expect(read.status).toBe(200);
    expect(read.body.version.name).toBe('Thread writer');
    expect(read.body.version.version).toBe(1);
    // Archived persona history is still readable.
    expect((await alice.get(`/api/personas/${p.id}/versions`)).status).toBe(200);
  });
});

describe('archive', () => {
  it('hides the persona from the list, keeps it under ?archived=1, and can be undone', async () => {
    const p = await create(alice, { name: 'Archivable' });
    expect((await alice.del(`/api/personas/${p.id}`)).status).toBe(200);
    const list = await alice.get<{ personas: Persona[] }>('/api/personas');
    expect(list.body.personas.some((x) => x.id === p.id)).toBe(false);
    const all = await alice.get<{ personas: Persona[] }>('/api/personas?archived=1');
    const found = all.body.personas.find((x) => x.id === p.id);
    expect(found?.archived).toBe(true);

    // An archived persona is not usable on a note: resolve falls back to the default.
    expect(resolvePersona(t.ctx, alice.userId, p.id)?.personaId).toBe(DEFAULT_ID);

    const back = await alice.post<{ persona: Persona }>(`/api/personas/${p.id}/unarchive`);
    expect(back.status).toBe(200);
    expect(back.body.persona.archived).toBe(false);
    expect(resolvePersona(t.ctx, alice.userId, p.id)?.id).toBe(p.current.id);
  });
});

describe('limits and validation', () => {
  it('enforces 60 / 140 / 4000 and the eagerness enum', async () => {
    expect((await alice.post('/api/personas', input({ name: 'n'.repeat(60) }))).status).toBe(201);
    expect((await alice.post('/api/personas', input({ name: 'n'.repeat(61) }))).status).toBe(400);
    expect((await alice.post('/api/personas', input({ tagline: 't'.repeat(140) }))).status).toBe(201);
    expect((await alice.post('/api/personas', input({ tagline: 't'.repeat(141) }))).status).toBe(400);
    expect((await alice.post('/api/personas', input({ approach: 'a'.repeat(4000) }))).status).toBe(201);
    expect((await alice.post('/api/personas', input({ approach: 'a'.repeat(4001) }))).status).toBe(400);
    expect((await alice.post('/api/personas', input({ name: '   ' }))).status).toBe(400);
    expect((await alice.post('/api/personas', input({ name: 42 }))).status).toBe(400);
    expect((await alice.post('/api/personas', input({ eagerness: 'loud' }))).status).toBe(400);
    const bad = await alice.post<{ error: string; message: string }>('/api/personas', input({ name: 'x'.repeat(61) }));
    expect(bad.body.error).toBe('bad_request');
    expect(bad.body.message).toMatch(/60/);
    // Limits count characters, not UTF-16 units: 60 emoji fit.
    expect((await alice.post('/api/personas', input({ name: '🙂'.repeat(60) }))).status).toBe(201);
    // Edits are validated too.
    const p = await create(alice);
    expect((await alice.put(`/api/personas/${p.id}`, input({ approach: 'a'.repeat(4001) }))).status).toBe(400);
  });

  it('needs a session', async () => {
    expect((await t.anon.get('/api/personas')).status).toBe(401);
  });
});

describe('per-user isolation', () => {
  it("another user's persona is 404 on every route and never listed", async () => {
    const p = await create(alice, { name: 'Private to Alice' });
    expect((await bob.get(`/api/personas/${p.id}`)).status).toBe(404);
    expect((await bob.put(`/api/personas/${p.id}`, input())).status).toBe(404);
    expect((await bob.put(`/api/personas/${p.id}`, { name: '' })).status).toBe(404); // no 400 leak
    expect((await bob.del(`/api/personas/${p.id}`)).status).toBe(404);
    expect((await bob.post(`/api/personas/${p.id}/unarchive`)).status).toBe(404);
    expect((await bob.post(`/api/personas/${p.id}/duplicate`)).status).toBe(404);
    expect((await bob.get(`/api/personas/${p.id}/versions`)).status).toBe(404);
    expect((await bob.post(`/api/personas/${p.id}/restore`, { versionId: p.current.id })).status).toBe(404);
    expect((await bob.get(`/api/persona-versions/${p.current.id}`)).status).toBe(404);

    const bobList = await bob.get<{ personas: Persona[] }>('/api/personas?archived=1');
    expect(bobList.body.personas.every((x) => x.builtin || x.ownerId === bob.userId)).toBe(true);
    expect(bobList.body.personas.some((x) => x.id === p.id)).toBe(false);

    // Alice's persona is untouched by Bob's attempts.
    const mine = await alice.get<{ persona: Persona }>(`/api/personas/${p.id}`);
    expect(mine.body.persona.current.version).toBe(1);
    expect(mine.body.persona.archived).toBe(false);
  });

  it("another user's persona can't be used on a note: resolve falls back to the default", async () => {
    const p = await create(alice, { name: 'Alice only' });
    expect(resolvePersona(t.ctx, alice.userId, p.id)?.id).toBe(p.current.id);
    const forBob = resolvePersona(t.ctx, bob.userId, p.id);
    expect(forBob?.personaId).toBe(DEFAULT_ID);
    expect(resolvePersona(t.ctx, bob.userId, null)?.personaId).toBe(DEFAULT_ID);
    expect(resolvePersona(t.ctx, bob.userId, 'does-not-exist')?.personaId).toBe(DEFAULT_ID);
    expect(resolvePersona(t.ctx, bob.userId, builtinPersonaId('skeptic'))?.name).toBe('Skeptic');
  });

  it('unknown and malformed ids are 404', async () => {
    expect((await alice.get('/api/personas/nope')).status).toBe(404);
    expect((await alice.get('/api/personas/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await alice.get('/api/persona-versions/00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });
});
