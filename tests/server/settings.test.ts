// OWNER: S14 settings-memory. Settings: prefs validation + persistence, profile, own key
// masking, own base URL/model rules, delete account (this user's rows only).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startTestServer, insertNoteRow, type TestServer, type TestClient } from '../helpers/server';
import { ROUTES } from '../../shared/api';
import { DEFAULT_PREFS, type Prefs } from '../../shared/types';
import type { SettingsResponseExt } from '../../server/settings/contract';
import { DELETE_ACCOUNT_PATH } from '../../server/settings/contract';
import { getPrefs, sanitizePrefs } from '../../server/settings/prefs';
import { getOwnAi, keyHint, validateBaseUrl } from '../../server/settings/ownAi';
import { addMemory } from '../../server/memory/repo';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;

const KEY = 'sk-test-ABCDEFGHIJKLMNOPQRSTUV-wxyz';

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-set@example.com', 'Alice');
  bob = await t.login('bob-set@example.com', 'Bob');
});
afterAll(async () => { await t.close(); });

describe('GET /api/settings', () => {
  it('returns profile, default prefs, usage and no key', async () => {
    const r = await alice.get<SettingsResponseExt>(ROUTES.settings);
    expect(r.status).toBe(200);
    expect(r.body.profile).toEqual({ displayName: 'Alice', email: 'alice-set@example.com', avatarUrl: null });
    expect(r.body.prefs).toEqual(DEFAULT_PREFS);
    expect(r.body.hasOwnKey).toBe(false);
    expect(r.body.ownAi).toEqual({ hasKey: false, keyHint: null, baseUrl: null, model: null });
    expect(r.body.usage).toEqual(expect.objectContaining({ used: 0 }));
    expect(r.body.serverAi.provider).toBe('mock');
  });

  it('needs a session', async () => {
    expect((await t.anon.get(ROUTES.settings)).status).toBe(401);
  });
});

describe('prefs', () => {
  it('persists every pref and applies a partial patch on top', async () => {
    const all: Prefs = {
      defaultMode: 'ask', pace: 'slow', placement: 'marks', theme: 'dark', textSize: 'large', pageWidth: 760,
      aiLettering: 'sans', inkColor: 'teal', voiceName: 'sage', voiceSpeed: 1.25, autoSpeak: true,
      webDefault: true, workspaceSearch: true,
    };
    const r = await alice.patch<SettingsResponseExt>(ROUTES.settings, { prefs: all });
    expect(r.status).toBe(200);
    expect(r.body.prefs).toEqual(all);
    expect((await alice.get<SettingsResponseExt>(ROUTES.settings)).body.prefs).toEqual(all);

    const r2 = await alice.patch<SettingsResponseExt>(ROUTES.settings, { prefs: { theme: 'light', voiceName: null } });
    expect(r2.body.prefs).toEqual({ ...all, theme: 'light', voiceName: null });
    expect(getPrefs(t.ctx, alice.userId)).toEqual({ ...all, theme: 'light', voiceName: null });
    // Bob is untouched.
    expect((await bob.get<SettingsResponseExt>(ROUTES.settings)).body.prefs).toEqual(DEFAULT_PREFS);
  });

  const bad: [string, unknown][] = [
    ['defaultMode', 'always'], ['pace', 'fast'], ['placement', 'left'], ['theme', 'sepia'],
    ['textSize', 'huge'], ['pageWidth', 559], ['pageWidth', 881], ['pageWidth', 700.5], ['pageWidth', '700'],
    ['aiLettering', 'mono'], ['inkColor', 'red'], ['voiceName', 7], ['voiceName', 'v'.repeat(101)],
    ['voiceSpeed', 0.5], ['voiceSpeed', 2], ['autoSpeak', 'yes'], ['webDefault', 1], ['workspaceSearch', null],
    ['notAPref', true],
  ];
  it.each(bad)('rejects %s = %j with 400 and changes nothing', async (key, value) => {
    const before = (await bob.get<SettingsResponseExt>(ROUTES.settings)).body.prefs;
    const r = await bob.patch(ROUTES.settings, { prefs: { theme: 'dark', [key]: value } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('bad_request');
    expect((await bob.get<SettingsResponseExt>(ROUTES.settings)).body.prefs).toEqual(before);
  });

  it('rejects non-object prefs and unknown top-level fields', async () => {
    expect((await bob.patch(ROUTES.settings, { prefs: ['dark'] })).status).toBe(400);
    expect((await bob.patch(ROUTES.settings, { prefs: null })).status).toBe(400);
    expect((await bob.patch(ROUTES.settings, { isAdmin: true })).status).toBe(400);
  });

  it('a stored bad value falls back to its default without losing the rest', () => {
    expect(sanitizePrefs({ theme: 'dark', pageWidth: 9999, inkColor: 'neon', _ownAi: { model: 'x' } }))
      .toEqual({ ...DEFAULT_PREFS, theme: 'dark' });
  });
});

describe('profile', () => {
  it('sets, trims and clears the display name; sets onboarded', async () => {
    const r = await bob.patch<SettingsResponseExt>(ROUTES.settings, { displayName: '  Bob   Ross ', onboarded: true });
    expect(r.body.profile.displayName).toBe('Bob Ross');
    expect(r.body.onboarded).toBe(true);
    expect((await bob.patch<SettingsResponseExt>(ROUTES.settings, { displayName: '   ' })).body.profile.displayName).toBeNull();
    expect((await bob.patch(ROUTES.settings, { displayName: 'n'.repeat(81) })).status).toBe(400);
    const me = await bob.get(ROUTES.auth.me);
    expect(me.body.user.displayName).toBeNull();
  });

  it('a bad field in the same patch changes nothing else', async () => {
    const r = await bob.patch(ROUTES.settings, { displayName: 'Changed', prefs: { theme: 'nope' } });
    expect(r.status).toBe(400);
    expect((await bob.get<SettingsResponseExt>(ROUTES.settings)).body.profile.displayName).toBeNull();
  });
});

describe('own API key', () => {
  it('is stored server-side and never returned in full', async () => {
    const r = await alice.patch<SettingsResponseExt>(ROUTES.settings, { openaiKey: `  ${KEY}  ` });
    expect(r.status).toBe(200);
    expect(r.body.hasOwnKey).toBe(true);
    expect(r.body.ownAi).toEqual({ hasKey: true, keyHint: '…wxyz', baseUrl: null, model: null });
    expect(JSON.stringify(r.body)).not.toContain('ABCDEFGHIJ');

    const g = await alice.fetch(ROUTES.settings);
    const raw = await g.text();
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain('ABCDEFGHIJ');
    const me = await alice.fetch(ROUTES.auth.me);
    expect(await me.text()).not.toContain('ABCDEFGHIJ');

    const row = t.ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(alice.userId) as { openai_key: string };
    expect(row.openai_key).toBe(KEY);
    expect(getOwnAi(t.ctx, alice.userId)).toEqual({ apiKey: KEY, baseUrl: null, model: null });
  });

  it('short keys get no hint at all', () => {
    expect(keyHint('sk-1234')).toBeNull();
    expect(keyHint('sk-0123456789abcdef')).toBe('…cdef');
  });

  it('rejects keys with spaces or that are empty', async () => {
    expect((await bob.patch(ROUTES.settings, { openaiKey: 'sk has spaces' })).status).toBe(400);
    expect((await bob.patch(ROUTES.settings, { openaiKey: '   ' })).status).toBe(400);
    expect((await bob.patch(ROUTES.settings, { openaiKey: 'k'.repeat(401) })).status).toBe(400);
  });

  it('base URL and model need an own key', async () => {
    const r = await bob.patch(ROUTES.settings, { openaiBaseUrl: 'https://llm.example.com/v1' });
    expect(r.status).toBe(400);
    expect((await bob.patch(ROUTES.settings, { openaiModel: 'my-model' })).status).toBe(400);
    expect(getOwnAi(t.ctx, bob.userId)).toBeNull();
  });

  it('stores base URL and model with the key, and clearing the key clears them', async () => {
    const r = await alice.patch<SettingsResponseExt>(ROUTES.settings, {
      openaiBaseUrl: 'https://llm.example.com/v1/', openaiModel: ' my-model ',
    });
    expect(r.status).toBe(200);
    expect(r.body.ownAi).toEqual({ hasKey: true, keyHint: '…wxyz', baseUrl: 'https://llm.example.com/v1', model: 'my-model' });
    expect(getOwnAi(t.ctx, alice.userId)).toEqual({ apiKey: KEY, baseUrl: 'https://llm.example.com/v1', model: 'my-model' });
    // Prefs never carry the private connection fields.
    expect(Object.keys(r.body.prefs).sort()).toEqual(Object.keys(DEFAULT_PREFS).sort());

    expect((await alice.patch(ROUTES.settings, { openaiBaseUrl: 'ftp://x.example.com' })).status).toBe(400);
    expect((await alice.patch(ROUTES.settings, { openaiBaseUrl: 'https://u:p@x.example.com' })).status).toBe(400);
    expect((await alice.patch(ROUTES.settings, { openaiBaseUrl: 'not a url' })).status).toBe(400);

    const c = await alice.patch<SettingsResponseExt>(ROUTES.settings, { openaiKey: null });
    expect(c.body.hasOwnKey).toBe(false);
    expect(c.body.ownAi).toEqual({ hasKey: false, keyHint: null, baseUrl: null, model: null });
    expect(getOwnAi(t.ctx, alice.userId)).toBeNull();
    // Prefs survive key changes.
    expect(c.body.prefs.theme).toBe('light');
  });

  it('in production only public https addresses are allowed', () => {
    expect(validateBaseUrl('https://api.example.com/v1', true)).toBe('https://api.example.com/v1');
    for (const bad of ['http://api.example.com/v1', 'https://localhost:11434/v1', 'https://127.0.0.1/v1',
      'https://10.0.0.5/v1', 'https://192.168.1.2/v1', 'https://172.20.0.1/v1', 'https://169.254.169.254/latest',
      'https://[::1]/v1', 'https://box.internal/v1']) {
      expect(() => validateBaseUrl(bad, true)).toThrow();
    }
    // Self-hosted dev may point at a local model.
    expect(validateBaseUrl('http://localhost:11434/v1', false)).toBe('http://localhost:11434/v1');
  });
});

describe('delete account', () => {
  it('needs the matching email', async () => {
    const u = await t.login('dora-set@example.com');
    expect((await u.post(DELETE_ACCOUNT_PATH, { email: 'someone@else.com' })).status).toBe(400);
    expect((await u.post(DELETE_ACCOUNT_PATH, {})).status).toBe(400);
    expect((await u.get(ROUTES.settings)).status).toBe(200);
  });

  it("removes every row and asset of this user and nothing of anyone else's", async () => {
    const gone = await t.login('gone-set@example.com');
    const keep = await t.login('keep-set@example.com');
    const db = t.ctx.db;
    const now = Date.now();
    const seed = (userId: string, tag: string) => {
      const noteId = insertNoteRow(t.ctx, userId, { title: `${tag} note`, text: `${tag} body` });
      db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(noteId, userId, tag, `${tag} body`);
      db.prepare('INSERT INTO folders (id, user_id, name, created_at) VALUES (?, ?, ?, ?)').run(`${tag}-folder-id`, userId, tag, now);
      const thoughtId = `${tag}-thought-id`;
      db.prepare("INSERT INTO thoughts (id, user_id, note_id, kind, origin, quote, created_at, updated_at) VALUES (?, ?, ?, 'question', 'read', 'q', ?, ?)").run(thoughtId, userId, noteId, now, now);
      db.prepare("INSERT INTO thought_messages (id, thought_id, user_id, author, text, created_at) VALUES (?, ?, ?, 'ai', 'hi', ?)").run(`${tag}-tm-id`, thoughtId, userId, now);
      db.prepare("INSERT INTO chat_messages (id, note_id, user_id, author, text, created_at) VALUES (?, ?, ?, 'user', 'hi', ?)").run(`${tag}-chat-id`, noteId, userId, now);
      db.prepare('INSERT INTO personas (id, owner_id, created_at) VALUES (?, ?, ?)').run(`${tag}-persona-id`, userId, now);
      db.prepare("INSERT INTO persona_versions (id, persona_id, version, name, created_at) VALUES (?, ?, 1, 'P', ?)").run(`${tag}-pv-id`, `${tag}-persona-id`, now);
      db.prepare('INSERT INTO shares (token, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(`${tag}-share-token-000000000000000`, noteId, userId, now);
      db.prepare("INSERT INTO usage_events (id, user_id, task, counted, created_at) VALUES (?, ?, 'read', 1, ?)").run(`${tag}-usage-id`, userId, now);
      db.prepare("INSERT INTO assets (id, user_id, note_id, mime, bytes, sha256, storage_path, created_at) VALUES (?, ?, ?, 'image/png', 4, 'h', ?, ?)").run(`${tag}-asset-id`, userId, noteId, `${userId}/${tag}-asset-id`, now);
      const dir = join(t.config.dataDir, 'assets', userId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${tag}-asset-id`), 'PNG!');
      addMemory(t.ctx, userId, `${tag} memory`, 'user');
    };
    seed(gone.userId, 'gone');
    seed(keep.userId, 'keep');
    db.prepare('INSERT INTO magic_links (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)').run('gone-hash', 'gone-set@example.com', now, now + 1000);

    const r = await gone.post(DELETE_ACCOUNT_PATH, { email: 'GONE-set@example.com ' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });

    const count = (table: string, col: string, id: string) =>
      Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).get(id) as { n: number }).n);
    for (const [table, col] of [
      ['users', 'id'], ['sessions', 'user_id'], ['notes', 'user_id'], ['notes_fts', 'user_id'], ['folders', 'user_id'],
      ['thoughts', 'user_id'], ['thought_messages', 'user_id'], ['chat_messages', 'user_id'], ['personas', 'owner_id'],
      ['shares', 'user_id'], ['usage_events', 'user_id'], ['assets', 'user_id'], ['memories', 'user_id'],
    ] as const) {
      expect(count(table, col, gone.userId), `${table} for deleted user`).toBe(0);
      expect(count(table, col, keep.userId), `${table} for other user`).toBeGreaterThan(0);
    }
    expect(count('persona_versions', 'id', 'gone-pv-id')).toBe(0);
    expect(count('persona_versions', 'id', 'keep-pv-id')).toBe(1);
    expect(count('magic_links', 'email', 'gone-set@example.com')).toBe(0);
    expect(existsSync(join(t.config.dataDir, 'assets', gone.userId))).toBe(false);
    expect(existsSync(join(t.config.dataDir, 'assets', keep.userId, 'keep-asset-id'))).toBe(true);

    // The old cookie no longer works.
    expect((await gone.get(ROUTES.settings)).status).toBe(401);
    expect((await keep.get(ROUTES.settings)).status).toBe(200);
  });
});
