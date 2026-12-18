// OWNER: Slice A (auth server). Owner setup, password hashing, password sign-in with lockout,
// password sign-up under the sign-up policy, invites through magic links, and the legacy migration.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, type TestServer } from '../helpers/server';
import { SESSION_COOKIE } from '../../shared/brand';
import { AUTH_ROUTES, LOGIN_LOCK_MS, INVITE_TTL_MS } from '../../shared/auth';
import { hashPassword, verifyPassword, DUMMY_HASH, passwordProblem } from '../../server/auth/password';
import { Throttle } from '../../server/auth/throttle';
import { openDb, migrate, MIGRATIONS_DIR } from '../../server/db/index';
import { setMailerOverride, type MailMessage } from '../../server/auth/mailer';

const PROD = { NODE_ENV: 'production', SESSION_SECRET: 'test-secret' };
const PW = 'correct horse battery';

interface Res { status: number; body: any; cookie: string | null; location: string | null }

async function call(t: TestServer, method: string, path: string, body?: unknown, cookie?: string | null): Promise<Res> {
  const res = await fetch(t.url + path, {
    method,
    redirect: 'manual',
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ }
  const set = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return { status: res.status, body: parsed, cookie: set ? set.split(';')[0] : null, location: res.headers.get('location') };
}

const me = async (t: TestServer, cookie?: string | null) => (await call(t, 'GET', '/api/auth/me', undefined, cookie)).body;

async function setup(t: TestServer, email = 'owner@example.com', extra: Record<string, unknown> = {}) {
  const r = await call(t, 'POST', AUTH_ROUTES.setup, { email, password: PW, displayName: 'Olive', ...extra });
  expect(r.status).toBe(201);
  return r;
}

// ---------- units ----------

describe('password hashing', () => {
  it('stores scrypt$15$8$1$salt$hash and verifies only the right password', async () => {
    const h = await hashPassword(PW);
    expect(h).toMatch(/^scrypt\$15\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    expect(h).not.toContain(PW);
    expect(await verifyPassword(PW, h)).toBe(true);
    expect(await verifyPassword(PW + '!', h)).toBe(false);
    expect(await hashPassword(PW)).not.toBe(h); // fresh salt every time
  });

  it('never matches the dummy hash or a malformed value', async () => {
    expect(await verifyPassword('', DUMMY_HASH)).toBe(false);
    expect(await verifyPassword(PW, DUMMY_HASH)).toBe(false);
    for (const bad of [null, undefined, '', 'plain', 'scrypt$99$8$1$aaaa$bbbb', 'bcrypt$x$y$z$a$b']) {
      expect(await verifyPassword(PW, bad)).toBe(false);
    }
  });

  it('checks length and refuses the email as the password', () => {
    expect(passwordProblem('short')).toMatch(/at least 12/);
    expect(passwordProblem('x'.repeat(257))).toMatch(/at most 256/);
    expect(passwordProblem(' '.repeat(12))).toMatch(/spaces/);
    expect(passwordProblem('me@example.com', 'ME@example.com')).toMatch(/email/);
    expect(passwordProblem(42)).toBeTruthy();
    expect(passwordProblem(PW, 'me@example.com')).toBeNull();
  });
});

describe('Throttle', () => {
  it('locks at max failures, reports the wait, unlocks after the lock and on success', () => {
    let now = 1_000_000;
    const t = new Throttle({ max: 3, windowMs: 60_000, lockMs: 10_000, now: () => now });
    expect(t.fail('k').locked).toBe(false);
    expect(t.fail('k').locked).toBe(false);
    expect(t.fail('k')).toEqual({ locked: true, retryAfterMs: 10_000 });
    now += 4_000;
    expect(t.check('k')).toEqual({ locked: true, retryAfterMs: 6_000 });
    expect(t.check('other').locked).toBe(false);
    now += 6_000;
    expect(t.check('k').locked).toBe(false);
    expect(t.fail('k').locked).toBe(false); // counting starts over after a lock
    t.fail('k');
    t.succeed('k');
    expect(t.fail('k').locked).toBe(false);
  });

  it('forgets failures once the window passes', () => {
    let now = 0;
    const t = new Throttle({ max: 2, windowMs: 1_000, lockMs: 5_000, now: () => now });
    t.fail('k');
    now += 1_001;
    expect(t.fail('k').locked).toBe(false);
  });
});

// ---------- owner setup ----------

describe('owner setup on a fresh production install', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(PROD); });
  afterAll(() => t.close());

  it('shows needsSetup with providers unchanged', async () => {
    const m = await me(t);
    expect(m.user).toBeNull();
    expect(m.providers).toEqual({ google: false, magicLink: false, dev: false });
    expect(m.auth).toEqual({
      needsSetup: true, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role: null, hasPassword: null,
      signInMode: 'always', autoSignIn: false, passwordOptional: true,
    });
  });

  it('refuses a weak password and a bad email', async () => {
    expect((await call(t, 'POST', AUTH_ROUTES.setup, { email: 'o@example.com', password: 'short' })).body.error).toBe('weak_password');
    expect((await call(t, 'POST', AUTH_ROUTES.setup, { email: 'nope', password: PW })).status).toBe(400);
    expect((await me(t)).auth.needsSetup).toBe(true);
  });

  it('creates the owner with a password and signs in', async () => {
    const r = await setup(t, 'Owner@Example.com');
    expect(r.body.user.email).toBe('owner@example.com');
    expect(r.body.user.displayName).toBe('Olive');
    expect(r.cookie).toBeTruthy();
    const row = t.ctx.db.prepare('SELECT role, password_hash FROM users WHERE email = ?').get('owner@example.com') as { role: string; password_hash: string };
    expect(row.role).toBe('owner');
    expect(row.password_hash.startsWith('scrypt$')).toBe(true);
    expect(row.password_hash).not.toContain(PW);
    const m = await me(t, r.cookie);
    expect(m.user.email).toBe('owner@example.com');
    expect(m.auth).toMatchObject({ needsSetup: false, role: 'owner', hasPassword: true, signups: 'invite' });
    const s = t.ctx.db.prepare('SELECT method, device_id FROM sessions WHERE user_id = ?').get(r.body.user.id) as { method: string; device_id: string };
    expect(s.method).toBe('setup');
    expect(s.device_id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('a second setup is 409 already_set_up', async () => {
    const r = await call(t, 'POST', AUTH_ROUTES.setup, { email: 'late@example.com', password: PW });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('already_set_up');
    expect(r.cookie).toBeNull();
  });
});

describe('owner setup without a password', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(PROD); });
  afterAll(() => t.close());

  it('creates the owner without a password and starts in home mode', async () => {
    const r = await call(t, 'POST', AUTH_ROUTES.setup, { email: 'home@example.com', displayName: 'Hal' });
    expect(r.status).toBe(201);
    expect(r.cookie).toBeTruthy();
    const row = t.ctx.db.prepare('SELECT role, password_hash FROM users WHERE email = ?').get('home@example.com') as { role: string; password_hash: string | null };
    expect(row).toEqual({ role: 'owner', password_hash: null });
    // Signed in by the session, and by home mode without one.
    expect((await me(t, r.cookie)).auth).toMatchObject({ role: 'owner', hasPassword: false, signInMode: 'home', autoSignIn: false });
    const anon = await me(t);
    expect(anon.user.email).toBe('home@example.com');
    expect(anon.auth).toMatchObject({ role: 'owner', autoSignIn: true, signInMode: 'home' });
  });

  it('an empty password counts as none, but a short one is still refused', async () => {
    const e = await startTestServer(PROD);
    try {
      expect((await call(e, 'POST', AUTH_ROUTES.setup, { email: 'o@example.com', password: 'short' })).body.error).toBe('weak_password');
      const r = await call(e, 'POST', AUTH_ROUTES.setup, { email: 'o@example.com', password: '' });
      expect(r.status).toBe(201);
    } finally {
      await e.close();
    }
  });

  it('a password is required where automatic sign-in would not apply', async () => {
    const forced = await startTestServer({ ...PROD, SIGN_IN_MODE: 'always' });
    try {
      expect((await me(forced)).auth.passwordOptional).toBe(false);
      const r = await call(forced, 'POST', AUTH_ROUTES.setup, { email: 'o@example.com' });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('weak_password');
      expect((await me(forced)).auth.needsSetup).toBe(true);
    } finally {
      await forced.close();
    }
    // Through a proxy (no TRUST_PROXY) the request isn't known to be from home.
    const proxied = await startTestServer(PROD);
    try {
      const res = await fetch(proxied.url + AUTH_ROUTES.setup, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ email: 'o@example.com' }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('weak_password');
    } finally {
      await proxied.close();
    }
  });
});

describe('OWNER_SETUP_TOKEN', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer({ ...PROD, OWNER_SETUP_TOKEN: 'let-me-in-please' }); });
  afterAll(() => t.close());

  it('asks for the token and refuses a wrong one', async () => {
    expect((await me(t)).auth.setupNeedsToken).toBe(true);
    for (const setupToken of [undefined, '', 'wrong', 'let-me-in-pleasE']) {
      const r = await call(t, 'POST', AUTH_ROUTES.setup, { email: 'o@example.com', password: PW, setupToken });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('setup_token');
    }
    expect((await me(t)).auth.needsSetup).toBe(true);
  });

  it('accepts the right token', async () => {
    await setup(t, 'o@example.com', { setupToken: 'let-me-in-please' });
  });
});

// ---------- password sign-in ----------

describe('password sign-in', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer(PROD);
    await setup(t);
    // An account with no password (as if made by a magic link).
    t.ctx.db.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('nopw-user-1', 'nopw@example.com', 1, 1)").run();
  });
  afterAll(() => t.close());

  const signIn = (email: string, password: string) => call(t, 'POST', AUTH_ROUTES.passwordSignIn, { email, password });

  it('signs in with the right password', async () => {
    const r = await signIn('OWNER@example.com', PW);
    expect(r.status).toBe(200);
    expect(r.body.user.email).toBe('owner@example.com');
    expect((await me(t, r.cookie)).user.email).toBe('owner@example.com');
    const methods = t.ctx.db.prepare("SELECT method FROM sessions WHERE method = 'password'").all();
    expect(methods.length).toBeGreaterThan(0);
  });

  it('a wrong password, an unknown email and a password-less account all get the same 401', async () => {
    const a = await signIn('owner@example.com', 'not the password!');
    const b = await signIn('nobody@example.com', PW);
    const c = await signIn('nopw@example.com', PW);
    const d = await signIn('not-an-email', PW);
    for (const r of [a, b, c, d]) {
      expect(r.status).toBe(401);
      expect(r.cookie).toBeNull();
    }
    expect(b.body).toEqual(a.body);
    expect(c.body).toEqual(a.body);
    expect(a.body.error).toBe('bad_credentials');
  });

  it('five failures lock the email for this client, then the lock lifts', async () => {
    const email = 'locked@example.com';
    t.ctx.db.prepare("INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES ('lock-user-1', ?, ?, 1, 1)").run(email, await hashPassword(PW));
    const results: number[] = [];
    for (let i = 0; i < 5; i++) results.push((await signIn(email, `wrong password ${i}`)).status);
    expect(results.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(results[4]).toBe(429);
    const locked = await signIn(email, PW);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('locked');
    expect(locked.body.retryAfterMs).toBeGreaterThan(0);
    expect(locked.body.retryAfterMs).toBeLessThanOrEqual(LOGIN_LOCK_MS);
    expect(locked.cookie).toBeNull();
    const real = t.ctx.now;
    t.ctx.now = () => real() + LOGIN_LOCK_MS + 1000;
    try {
      expect((await signIn(email, PW)).status).toBe(200);
    } finally { t.ctx.now = real; }
  });
});

// ---------- sign-up policy ----------

describe('password sign-up under the sign-up policy', () => {
  let t: TestServer;
  let owner: string;
  beforeAll(async () => {
    t = await startTestServer(PROD);
    owner = (await setup(t)).cookie!;
  });
  afterAll(() => t.close());

  const signUp = (body: Record<string, unknown>) => call(t, 'POST', AUTH_ROUTES.passwordSignUp, { password: PW, ...body });
  const invite = async (email?: string) => {
    const r = await call(t, 'POST', AUTH_ROUTES.invites, email ? { email } : {}, owner);
    expect(r.status).toBe(201);
    return new URL(r.body.url).searchParams.get('invite')!;
  };

  it('production defaults to invite-only', async () => {
    expect((await me(t)).auth.signups).toBe('invite');
    const r = await signUp({ email: 'new@example.com' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('signups_closed');
    expect((await signUp({ email: 'new@example.com', invite: 'x'.repeat(43) })).body.error).toBe('invite_invalid');
    expect(t.ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get('new@example.com')).toBeUndefined();
  });

  it('a valid invite creates a member once', async () => {
    const token = await invite();
    const r = await signUp({ email: 'friend@example.com', invite: token, displayName: 'Fran' });
    expect(r.status).toBe(201);
    expect(r.body.user.displayName).toBe('Fran');
    const m = await me(t, r.cookie);
    expect(m.auth).toMatchObject({ role: 'member', hasPassword: true });
    const s = t.ctx.db.prepare('SELECT method FROM sessions WHERE user_id = ?').get(r.body.user.id) as { method: string };
    expect(s.method).toBe('invite');
    const again = await signUp({ email: 'second@example.com', invite: token });
    expect(again.status).toBe(403);
    expect(again.body.error).toBe('invite_invalid');
  });

  it('respects an email-bound invite', async () => {
    const token = await invite('bound@example.com');
    expect((await signUp({ email: 'other@example.com', invite: token })).body.error).toBe('invite_invalid');
    expect((await signUp({ email: 'Bound@Example.com', invite: token })).status).toBe(201);
  });

  it('an expired invite fails', async () => {
    const token = await invite();
    const real = t.ctx.now;
    t.ctx.now = () => real() + INVITE_TTL_MS + 1000;
    try {
      expect((await signUp({ email: 'late@example.com', invite: token })).body.error).toBe('invite_invalid');
    } finally { t.ctx.now = real; }
  });

  it('without an invite, a taken email reads like any other (no enumeration)', async () => {
    const taken = await signUp({ email: 'owner@example.com' });
    const free = await signUp({ email: 'free@example.com' });
    expect(taken.status).toBe(403);
    expect(taken.body).toEqual(free.body);
  });

  it('an existing email is 409 and a weak password is 400', async () => {
    const token = await invite();
    expect((await signUp({ email: 'owner@example.com', invite: token })).status).toBe(409);
    expect((await signUp({ email: 'weak@example.com', invite: token, password: 'short' })).body.error).toBe('weak_password');
    // The invite was not spent by either failure.
    expect((await signUp({ email: 'weak@example.com', invite: token })).status).toBe(201);
  });

  it('opening sign-ups lets anyone sign up', async () => {
    expect((await call(t, 'PATCH', AUTH_ROUTES.access, { signups: 'open' }, owner)).status).toBe(200);
    expect((await me(t)).auth.signups).toBe('open');
    expect((await signUp({ email: 'walkin@example.com' })).status).toBe(201);
    await call(t, 'PATCH', AUTH_ROUTES.access, { signups: 'invite' }, owner);
  });
});

describe('dev login forces sign-ups open', () => {
  it('in development and with ENABLE_DEV_LOGIN in production', async () => {
    const dev = await startTestServer();
    try {
      expect((await me(dev)).auth.signups).toBe('open');
    } finally { await dev.close(); }
    const t = await startTestServer({ ...PROD, ENABLE_DEV_LOGIN: '1' });
    try {
      const owner = await t.login('owner@example.com');
      const access = await owner.patch(AUTH_ROUTES.access, { signups: 'invite' });
      expect(access.body).toMatchObject({ signups: 'open', storedSignups: 'invite', signupsForcedOpen: true });
      expect((await call(t, 'POST', AUTH_ROUTES.passwordSignUp, { email: 'anyone@example.com', password: PW })).status).toBe(201);
    } finally { await t.close(); }
  });
});

describe('legacy install', () => {
  it('an existing database with users migrates to open sign-ups and an owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nb-legacy-'));
    try {
      const old = join(dir, 'old-migrations');
      mkdirSync(old);
      copyFileSync(join(MIGRATIONS_DIR, '001_indexes.sql'), join(old, '001_indexes.sql'));
      const db = openDb(join(dir, 'app.sqlite'), { migrationsDir: old });
      db.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('legacy-a', 'a@example.com', 1, 1), ('legacy-b', 'b@example.com', 2, 2)").run();
      migrate(db);
      expect((db.prepare("SELECT value FROM instance_settings WHERE key = 'signups'").get() as { value: string }).value).toBe('open');
      expect(db.prepare("SELECT id FROM users WHERE role = 'owner'").all()).toEqual([{ id: 'legacy-a' }]);
      db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------- magic links under invite-only ----------

describe('magic links under invite-only', () => {
  let t: TestServer;
  let owner: string;
  const sent: MailMessage[] = [];
  beforeAll(async () => {
    t = await startTestServer({ ...PROD, MAGIC_LINK_ENABLED: '1' });
    setMailerOverride({ async send(m) { sent.push(m); } });
    owner = (await setup(t)).cookie!;
  });
  afterAll(async () => { setMailerOverride(undefined); await t.close(); });

  const linkIn = (m: MailMessage) => /https?:\/\/\S+/.exec(m.text)![0];
  const verify = (link: string) => call(t, 'GET', new URL(link).pathname + new URL(link).search);

  it('a new email gets {ok:true} and no mail', async () => {
    sent.length = 0;
    const r = await call(t, 'POST', '/api/auth/magic/request', { email: 'stranger@example.com' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
    expect(t.ctx.db.prepare('SELECT 1 FROM magic_links WHERE email = ?').get('stranger@example.com')).toBeUndefined();
  });

  it('an existing account still gets its link', async () => {
    sent.length = 0;
    expect((await call(t, 'POST', '/api/auth/magic/request', { email: 'owner@example.com' })).body).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    const v = await verify(linkIn(sent[0]));
    expect(v.location).toBe('/');
    expect((await me(t, v.cookie)).user.email).toBe('owner@example.com');
  });

  it('an invite rides through the link and is spent on verify', async () => {
    const inv = await call(t, 'POST', AUTH_ROUTES.invites, {}, owner);
    const token = new URL(inv.body.url).searchParams.get('invite')!;
    sent.length = 0;
    await call(t, 'POST', '/api/auth/magic/request', { email: 'guest@example.com', invite: token });
    expect(sent).toHaveLength(1);
    const v = await verify(linkIn(sent[0]));
    expect(v.status).toBe(302);
    expect((await me(t, v.cookie)).user.email).toBe('guest@example.com');
    const used = t.ctx.db.prepare('SELECT used_by FROM invites WHERE id = ?').get(inv.body.invite.id) as { used_by: string };
    expect(used.used_by).toBeTruthy();
  });

  it('a link whose invite was spent meanwhile goes to /signin?error=closed', async () => {
    const inv = await call(t, 'POST', AUTH_ROUTES.invites, {}, owner);
    const token = new URL(inv.body.url).searchParams.get('invite')!;
    sent.length = 0;
    await call(t, 'POST', '/api/auth/magic/request', { email: 'slow@example.com', invite: token });
    expect((await call(t, 'POST', AUTH_ROUTES.passwordSignUp, { email: 'fast@example.com', password: PW, invite: token })).status).toBe(201);
    const v = await verify(linkIn(sent[0]));
    expect(v.location).toBe('/signin?error=closed');
    expect(v.cookie).toBeNull();
    expect(t.ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get('slow@example.com')).toBeUndefined();
  });
});
