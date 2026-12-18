// OWNER: Slice A (auth server). Owner-only access settings: sign-up policy, the Google client
// (sealed at rest, never returned; env wins), members, and owner account deletion.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { AUTH_ROUTES } from '../../shared/auth';
import { resolveGoogle } from '../../server/auth/googleConfig';
import { unseal } from '../../server/lib/sealed';

const SECRET = 'GOCSPX-super-secret-value';
const CLIENT = 'db-client-1.apps.googleusercontent.com';

describe('admin access', () => {
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;
  beforeAll(async () => {
    t = await startTestServer({ GOOGLE_AUTH_URL: 'https://google.test/auth', GOOGLE_TOKEN_URL: 'https://google.test/token' });
    owner = await t.login('owner@example.com');
    member = await t.login('member@example.com', 'Mem');
  });
  afterAll(() => t.close());

  it('every admin route is owner-only', async () => {
    const calls = [
      member.get(AUTH_ROUTES.access),
      member.patch(AUTH_ROUTES.access, { signups: 'open' }),
      member.put(AUTH_ROUTES.googleClient, { clientId: CLIENT, clientSecret: SECRET }),
      member.del(AUTH_ROUTES.googleClient),
      member.post(AUTH_ROUTES.invites, {}),
      member.del(AUTH_ROUTES.inviteItem('some-invite-id')),
    ];
    for (const r of await Promise.all(calls)) {
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('owner_only');
    }
    expect((await t.anon.get(AUTH_ROUTES.access)).status).toBe(401);
    // The guard doesn't leak onto routes mounted after the admin router.
    expect((await member.get('/api/connectors')).status).not.toBe(403);
  });

  it('shows the current settings and members', async () => {
    const r = await owner.get(AUTH_ROUTES.access);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      signups: 'open', storedSignups: 'open', signupsForcedOpen: true,
      google: { source: null, clientId: null, hasSecret: false, redirectUri: `${t.config.publicUrl}/api/auth/google/callback` },
      invites: [],
    });
    expect(r.body.members.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual([
      ['owner@example.com', 'owner'], ['member@example.com', 'member'],
    ]);
    expect(r.body.members[1]).toMatchObject({ displayName: 'Mem', hasPassword: false });
  });

  it('stores the sign-up policy', async () => {
    const r = await owner.patch(AUTH_ROUTES.access, { signups: 'invite' });
    expect(r.body).toMatchObject({ signups: 'open', storedSignups: 'invite' }); // dev login forces open
    expect((await owner.patch(AUTH_ROUTES.access, { signups: 'closed' })).status).toBe(400);
    await owner.patch(AUTH_ROUTES.access, { signups: 'open' });
  });

  it('saves a Google client: sealed at rest, never returned, used by sign-in', async () => {
    expect((await t.anon.get('/api/auth/me')).body.providers.google).toBe(false);
    expect((await owner.put(AUTH_ROUTES.googleClient, { clientId: '', clientSecret: SECRET })).status).toBe(400);
    expect((await owner.put(AUTH_ROUTES.googleClient, { clientId: CLIENT, clientSecret: '' })).status).toBe(400);
    expect((await owner.put(AUTH_ROUTES.googleClient, { clientId: 'x'.repeat(201), clientSecret: SECRET })).status).toBe(400);

    const r = await owner.put(AUTH_ROUTES.googleClient, { clientId: CLIENT, clientSecret: SECRET });
    expect(r.status).toBe(200);
    expect(r.body.google).toMatchObject({ source: 'settings', clientId: CLIENT, hasSecret: true });
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    expect(JSON.stringify((await owner.get(AUTH_ROUTES.access)).body)).not.toContain(SECRET);

    const stored = t.ctx.db.prepare("SELECT value FROM instance_settings WHERE key = 'google_client_secret'").get() as { value: string };
    expect(stored.value.startsWith('v1.')).toBe(true);
    expect(stored.value).not.toContain(SECRET);
    expect(unseal(t.config, stored.value, 'instance:google_client_secret')).toBe(SECRET);

    const me = await t.anon.get('/api/auth/me');
    expect(me.body.providers.google).toBe(true);
    expect(JSON.stringify(me.body)).not.toContain(SECRET);

    expect(resolveGoogle(t.ctx)).toEqual({ clientId: CLIENT, clientSecret: SECRET, authUrl: 'https://google.test/auth', tokenUrl: 'https://google.test/token' });
    const start = await t.anon.fetch('/api/auth/google/start?redirectTo=/library');
    expect(start.status).toBe(302);
    const loc = new URL(start.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://google.test/auth');
    expect(loc.searchParams.get('client_id')).toBe(CLIENT);
    expect(loc.toString()).not.toContain(SECRET);
  });

  it('a start with an invite stores only its hash on the state', async () => {
    const token = 'a'.repeat(43);
    const start = await t.anon.fetch(`/api/auth/google/start?invite=${token}`);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const row = t.ctx.db.prepare('SELECT invite_hash FROM oauth_states WHERE state = ?').get(state) as { invite_hash: string };
    expect(row.invite_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.invite_hash).not.toContain(token);
  });

  it('a secret that no longer unseals turns Google off instead of failing', async () => {
    const stored = t.ctx.db.prepare("SELECT value FROM instance_settings WHERE key = 'google_client_secret'").get() as { value: string };
    const parts = stored.value.split('.');
    parts[3] = Buffer.from('tampered!').toString('base64url');
    t.ctx.db.prepare("UPDATE instance_settings SET value = ? WHERE key = 'google_client_secret'").run(parts.join('.'));
    try {
      expect((await t.anon.get('/api/auth/me')).body.providers.google).toBe(false);
      expect((await t.anon.get('/api/auth/google/start')).status).toBe(404);
    } finally {
      t.ctx.db.prepare("UPDATE instance_settings SET value = ? WHERE key = 'google_client_secret'").run(stored.value);
    }
  });

  it('removing the client turns Google off', async () => {
    const r = await owner.del(AUTH_ROUTES.googleClient);
    expect(r.status).toBe(200);
    expect(r.body.google).toMatchObject({ source: null, clientId: null, hasSecret: false });
    expect((await t.anon.get('/api/auth/me')).body.providers.google).toBe(false);
    expect((await t.anon.get('/api/auth/google/start')).status).toBe(404);
  });
});

describe('Google client from env', () => {
  it('env wins and the client can’t be changed in Settings', async () => {
    const t = await startTestServer({ GOOGLE_CLIENT_ID: 'env-client', GOOGLE_CLIENT_SECRET: 'env-secret' });
    try {
      const owner = await t.login('owner@example.com');
      const r = await owner.get(AUTH_ROUTES.access);
      expect(r.body.google).toMatchObject({ source: 'env', clientId: 'env-client', hasSecret: true });
      expect(JSON.stringify(r.body)).not.toContain('env-secret');
      const put = await owner.put(AUTH_ROUTES.googleClient, { clientId: CLIENT, clientSecret: SECRET });
      expect(put.status).toBe(409);
      expect(put.body.error).toBe('google_env');
      expect((await owner.del(AUTH_ROUTES.googleClient)).status).toBe(409);
      // A client left in the table from before still loses to env.
      t.ctx.db.prepare("INSERT INTO instance_settings (key, value, updated_at) VALUES ('google_client_id', 'stale', 0)").run();
      expect(resolveGoogle(t.ctx)?.clientId).toBe('env-client');
      const start = await t.anon.fetch('/api/auth/google/start');
      expect(new URL(start.headers.get('location')!).searchParams.get('client_id')).toBe('env-client');
    } finally { await t.close(); }
  });
});

describe('deleting the owner account', () => {
  it('is refused while members remain, and a sole owner may leave', async () => {
    const t = await startTestServer();
    try {
      const owner = await t.login('owner@example.com');
      const member = await t.login('member@example.com');
      const refused = await owner.post('/api/settings/delete-account', { email: 'owner@example.com' });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('owner_has_members');
      expect(t.ctx.db.prepare('SELECT 1 FROM users WHERE id = ?').get(owner.userId)).toBeTruthy();
      // The refusal comes before sign-out: the owner is still signed in on this device.
      const me = await owner.get('/api/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.auth.role).toBe('owner');
      expect((await owner.get('/api/settings')).status).toBe(200);

      expect((await member.post('/api/settings/delete-account', { email: 'member@example.com' })).status).toBe(200);
      const again = await t.login('owner@example.com');
      expect((await again.post('/api/settings/delete-account', { email: 'owner@example.com' })).status).toBe(200);
      expect((await t.anon.get('/api/auth/me')).body.auth.needsSetup).toBe(true);
      // The next account becomes the owner again.
      const next = await t.login('next@example.com');
      expect((await next.get('/api/auth/me')).body.auth.role).toBe('owner');
    } finally { await t.close(); }
  });
});
