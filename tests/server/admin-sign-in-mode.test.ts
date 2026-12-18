// OWNER: Slice A (auth server). "When to ask for sign-in" in Settings > People & access: owner
// only, stored, overridden by SIGN_IN_MODE, 'never' needs a confirm, and no switch may lock the
// owner out.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { AUTH_ROUTES } from '../../shared/auth';
import { SESSION_COOKIE } from '../../shared/brand';

const PROD = { NODE_ENV: 'production', SESSION_SECRET: 'test-secret' };
const PW = 'correct horse battery';

/** Set up the owner over HTTP (production has no dev login) and return a cookie client. */
async function setupOwner(t: TestServer, password?: string): Promise<TestClient & { me(): Promise<any> }> {
  const res = await fetch(t.url + AUTH_ROUTES.setup, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', displayName: 'Olive', ...(password ? { password } : {}) }),
  });
  expect(res.status).toBe(201);
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(t.url + path, {
      method,
      headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  return {
    cookie, userId: '',
    get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), patch: (p, b) => call('PATCH', p, b ?? {}),
    put: (p, b) => call('PUT', p, b ?? {}), del: (p) => call('DELETE', p),
    fetch: (p, init = {}) => fetch(t.url + p, { ...init, headers: { cookie, ...(init.headers as Record<string, string> | undefined) } }),
    me: async () => (await call('GET', '/api/auth/me')).body,
  };
}

describe('sign-in mode in access settings (development defaults)', () => {
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;
  beforeAll(async () => {
    t = await startTestServer();
    owner = await t.login('owner@example.com');
    member = await t.login('member@example.com');
  });
  afterAll(() => t.close());

  it('is owner only', async () => {
    const r = await member.patch(AUTH_ROUTES.access, { signInMode: 'never', confirmNever: true });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('owner_only');
  });

  it('reports the mode and the owner’s ways in', async () => {
    const r = await owner.get(AUTH_ROUTES.access);
    expect(r.body.signIn).toEqual({ mode: 'always', stored: 'always', fromEnv: false, ownerHasPassword: false, ownerOtherWayIn: true });
  });

  it('switches between the three modes and validates input', async () => {
    let r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'home' });
    expect(r.status).toBe(200);
    expect(r.body.signIn).toMatchObject({ mode: 'home', stored: 'home' });
    expect((await owner.get('/api/auth/me')).body.auth.signInMode).toBe('home');

    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'never' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('confirm_required');
    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'never', confirmNever: 'yes' });
    expect(r.body.error).toBe('confirm_required');
    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'never', confirmNever: true });
    expect(r.body.signIn.mode).toBe('never');

    expect((await owner.patch(AUTH_ROUTES.access, { signInMode: 'sometimes' })).status).toBe(400);
    expect((await owner.patch(AUTH_ROUTES.access, {})).status).toBe(400);
    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' });
    expect(r.body.signIn.mode).toBe('always');
    // Sign-ups alone still work as before, and leave the mode alone.
    r = await owner.patch(AUTH_ROUTES.access, { signups: 'invite' });
    expect(r.body).toMatchObject({ storedSignups: 'invite', signIn: { mode: 'always' } });
  });
});

describe('SIGN_IN_MODE on the server', () => {
  let t: TestServer;
  let owner: TestClient;
  beforeAll(async () => {
    t = await startTestServer({ SIGN_IN_MODE: 'home' });
    owner = await t.login('owner@example.com');
  });
  afterAll(() => t.close());

  it('wins and can’t be changed in Settings', async () => {
    expect((await owner.get(AUTH_ROUTES.access)).body.signIn).toMatchObject({ mode: 'home', stored: 'always', fromEnv: true });
    const r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('sign_in_mode_env');
  });
});

describe('lock-out guard (production, no email links)', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(PROD); });
  afterAll(() => t.close());

  it('refuses "always" while the owner has no password and no other way in', async () => {
    const owner = await setupOwner(t);
    let r = await owner.get(AUTH_ROUTES.access);
    expect(r.body.signIn).toEqual({ mode: 'home', stored: 'home', fromEnv: false, ownerHasPassword: false, ownerOtherWayIn: false });

    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('would_lock_out');
    expect(r.body.message).toMatch(/Set a password first/);
    expect((await owner.get(AUTH_ROUTES.access)).body.signIn.mode).toBe('home');

    // 'never' and 'home' stay allowed.
    expect((await owner.patch(AUTH_ROUTES.access, { signInMode: 'never', confirmNever: true })).status).toBe(200);
    expect((await owner.patch(AUTH_ROUTES.access, { signInMode: 'home' })).status).toBe(200);

    // With a password (set right after setup), "always" works.
    expect((await owner.put(AUTH_ROUTES.password, { password: PW })).status).toBe(200);
    r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' });
    expect(r.status).toBe(200);
    expect(r.body.signIn).toMatchObject({ mode: 'always', ownerHasPassword: true });
  });
});

describe('lock-out guard with email links on', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer({ ...PROD, MAGIC_LINK_ENABLED: '1' }); });
  afterAll(() => t.close());

  it('allows "always" without a password, since email links still work', async () => {
    const owner = await setupOwner(t);
    const r = await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' });
    expect(r.status).toBe(200);
    expect(r.body.signIn).toMatchObject({ mode: 'always', ownerHasPassword: false, ownerOtherWayIn: true });
  });
});

describe('removing the Google client', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(PROD); });
  afterAll(() => t.close());

  it('is refused when Google is a password-less owner’s only way in under "always"', async () => {
    const owner = await setupOwner(t);
    expect((await owner.put(AUTH_ROUTES.googleClient, { clientId: 'c.apps.googleusercontent.com', clientSecret: 'GOCSPX-x' })).status).toBe(200);
    t.ctx.db.prepare("UPDATE users SET google_sub = 'g-123' WHERE role = 'owner'").run();
    expect((await owner.patch(AUTH_ROUTES.access, { signInMode: 'always' })).status).toBe(200);
    const r = await owner.del(AUTH_ROUTES.googleClient);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('would_lock_out');
    // In home mode it can go.
    expect((await owner.patch(AUTH_ROUTES.access, { signInMode: 'home' })).status).toBe(200);
    expect((await owner.del(AUTH_ROUTES.googleClient)).status).toBe(200);
  });
});
