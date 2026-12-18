// OWNER: Slice A (auth server). The owner can remove their password (current password required),
// unless "Always" would then lock them out; members can't; a password can be set again, also
// from a device that is signed in automatically.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';
import { AUTH_ROUTES } from '../../shared/auth';
import { SESSION_COOKIE } from '../../shared/brand';
import { setInstanceSetting } from '../../server/settings/instance';
import { SIGN_IN_MODE_KEY } from '../../server/auth/autoSignIn';
import { hashPassword } from '../../server/auth/password';

const PROD = { NODE_ENV: 'production', SESSION_SECRET: 'test-secret' };
const PW = 'correct horse battery';
const NEW_PW = 'a brand new sentence here';

async function req(t: TestServer, cookie: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(t.url + path, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const cookieOf = (res: Response) => (res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? '').split(';')[0];

async function setup(t: TestServer, password?: string): Promise<string> {
  const res = await fetch(t.url + AUTH_ROUTES.setup, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', ...(password ? { password } : {}) }),
  });
  expect(res.status).toBe(201);
  return cookieOf(res);
}

async function signIn(t: TestServer, email: string, password: string): Promise<string> {
  const res = await fetch(t.url + AUTH_ROUTES.passwordSignIn, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

const pwHash = (t: TestServer) => (t.ctx.db.prepare("SELECT password_hash FROM users WHERE role = 'owner'").get() as { password_hash: string | null }).password_hash;

describe('removing the owner’s password (production, no email links)', () => {
  let t: TestServer;
  let owner: string;
  beforeAll(async () => {
    t = await startTestServer(PROD);
    owner = await setup(t, PW);
  });
  afterAll(() => t.close());

  it('is refused under "Always" when there is no other way in', async () => {
    const r = await req(t, owner, 'DELETE', AUTH_ROUTES.password, { currentPassword: PW });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('would_lock_out');
    expect(r.body.message).toMatch(/Always/);
    expect(pwHash(t)).toBeTruthy();
  });

  it('needs the current password', async () => {
    setInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY, 'home', Date.now());
    for (const currentPassword of [undefined, '', 'not my password at all']) {
      const r = await req(t, owner, 'DELETE', AUTH_ROUTES.password, { currentPassword });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('wrong_password');
    }
    expect(pwHash(t)).toBeTruthy();
  });

  it('removes it in home mode; sign-in with it stops working', async () => {
    // Clear the wrong-try counter with a right answer on the change form first.
    expect((await req(t, owner, 'PUT', AUTH_ROUTES.password, { currentPassword: PW, password: PW, signOutOthers: false })).status).toBe(200);
    const r = await req(t, owner, 'DELETE', AUTH_ROUTES.password, { currentPassword: PW });
    expect(r.status).toBe(200);
    expect(pwHash(t)).toBeNull();
    expect((await req(t, owner, 'GET', '/api/auth/me')).body.auth.hasPassword).toBe(false);
    const signin = await req(t, null, 'POST', AUTH_ROUTES.passwordSignIn, { email: 'owner@example.com', password: PW });
    expect(signin.status).toBe(401);
    // A second removal has nothing to remove.
    expect((await req(t, owner, 'DELETE', AUTH_ROUTES.password, { currentPassword: PW })).body.error).toBe('no_password');
  });

  it('a password can be set again from a device that signs in automatically', async () => {
    // No cookie at all: this request is the owner by home mode.
    const r = await req(t, null, 'PUT', AUTH_ROUTES.password, { password: NEW_PW });
    expect(r.status).toBe(200);
    expect(pwHash(t)).toBeTruthy();
    expect(await signIn(t, 'owner@example.com', NEW_PW)).toBeTruthy();
  });
});

describe('member password removal', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(); });
  afterAll(() => t.close());

  it('is owner only', async () => {
    await t.login('owner@example.com');
    const mem = await t.login('member@example.com');
    t.ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(PW), mem.userId);
    const r = await mem.fetch(AUTH_ROUTES.password, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ currentPassword: PW }) });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: string }).error).toBe('owner_only');
  });

  it('a member still needs a recent sign-in for a first password, even in home mode', async () => {
    const later = await startTestServer();
    try {
      await later.login('owner@example.com');
      const mem = await later.login('m2@example.com');
      later.ctx.db.prepare('UPDATE sessions SET created_at = created_at - 3600000 WHERE user_id = ?').run(mem.userId);
      setInstanceSetting(later.ctx.db, SIGN_IN_MODE_KEY, 'home', Date.now());
      const r = await mem.put(AUTH_ROUTES.password, { password: NEW_PW });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('reauth_required');
    } finally {
      await later.close();
    }
  });
});

describe('removing the password with email links on', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer({ ...PROD, MAGIC_LINK_ENABLED: '1' }); });
  afterAll(() => t.close());

  it('is allowed under "Always", since email links still work', async () => {
    const owner = await setup(t, PW);
    const r = await req(t, owner, 'DELETE', AUTH_ROUTES.password, { currentPassword: PW });
    expect(r.status).toBe(200);
    expect(pwHash(t)).toBeNull();
  });
});
