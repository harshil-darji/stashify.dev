// OWNER: S02 auth. Magic links, sessions, open-redirect protection, dev-login gating,
// Google OAuth (state + PKCE + nonce + signed id_token) against a fake Google, and SMTP delivery.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from 'node:net';
import { generateKeyPairSync, createSign, createHash, type KeyObject } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { startTestServer, type TestServer } from '../helpers/server';
import { SESSION_COOKIE } from '../../shared/brand';
import { sha256 } from '../../server/lib/ids';
import { safeRedirect } from '../../server/auth/redirect';
import { normalizeEmail } from '../../server/auth/magic';
import {
  verifyIdToken, pkceChallenge, nonceFor, clearJwksCache, jwksUrlFor, jwksResolver, GoogleAuthError,
} from '../../server/auth/google';
import {
  setMailerOverride, createSmtpMailer, buildMime, dotStuff, envelopeAddress, smtpConfigFromEnv, magicLinkEmail,
  type MailMessage,
} from '../../server/auth/mailer';

// ---------- helpers ----------

const cookieFrom = (res: Response): string | null => {
  const all = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const c = all.find((s) => s.startsWith(`${SESSION_COOKIE}=`));
  return c ? c.split(';')[0] : null;
};
const tokenOf = (link: string): string => new URL(link).searchParams.get('token')!;

async function requestLink(t: TestServer, email: string, redirectTo?: string): Promise<string> {
  const r = await t.anon.post('/api/auth/magic/request', { email, ...(redirectTo !== undefined ? { redirectTo } : {}) });
  expect(r.status).toBe(200);
  expect(r.body.ok).toBe(true);
  expect(typeof r.body.devLink).toBe('string');
  return r.body.devLink as string;
}

async function verify(t: TestServer, token: string): Promise<Response> {
  return fetch(`${t.url}/api/auth/magic/verify?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
}

async function me(t: TestServer, cookie: string | null) {
  const r = await fetch(`${t.url}/api/auth/me`, { headers: cookie ? { cookie } : {} });
  return (await r.json()) as { user: { id: string; email: string; displayName: string | null } | null; providers: Record<string, boolean> };
}

// ---------- unit: redirects and emails ----------

describe('safeRedirect', () => {
  it.each([
    ['https://evil.com', '/'],
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['\\\\evil.com', '/'],
    ['javascript:alert(1)', '/'],
    ['http:/evil.com', '/'],
    ['/%0d%0aSet-Cookie:x', '/%0d%0aSet-Cookie:x'],
    ['/\nfoo', '/'],
    ['  /n/abc?t=1#x ', '/n/abc?t=1#x'],
    ['/n/abc', '/n/abc'],
    ['/library', '/library'],
    ['/api/auth/signout', '/'],
    ['/signin', '/'],
    ['', '/'],
    [undefined, '/'],
    [42, '/'],
    ['/' + 'a'.repeat(2000), '/'],
    ['/./../../etc', '/etc'],
  ])('%j → %j', (input, out) => {
    expect(safeRedirect(input)).toBe(out);
  });
});

describe('normalizeEmail', () => {
  it('accepts and lowercases real addresses', () => {
    expect(normalizeEmail('  Ada@Example.COM ')).toBe('ada@example.com');
    expect(normalizeEmail('a.b+tag@mail.example.co.uk')).toBe('a.b+tag@mail.example.co.uk');
  });
  it.each(['', 'nope', 'a@b', 'a@@b.com', 'a b@c.com', 'a@b.com\r\nBcc: x@y.com', 'a@.com', 'a@b..com', 'x'.repeat(65) + '@b.com', null, 5])(
    'rejects %j', (bad) => { expect(normalizeEmail(bad)).toBeNull(); },
  );
});

// ---------- magic link + sessions (dev/test server) ----------

describe('magic link', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(); });
  afterAll(async () => { await t.close(); });

  it('request → devLink → verify sets the cookie → /me returns the user', async () => {
    const link = await requestLink(t, 'Writer@Example.com', '/library');
    expect(link).toContain('/api/auth/magic/verify?token=');
    const res = await verify(t, tokenOf(link));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/library');
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).not.toContain('Secure'); // PUBLIC_URL is http in tests
    const cookie = cookieFrom(res);
    const m = await me(t, cookie);
    expect(m.user?.email).toBe('writer@example.com');
    expect(m.providers).toEqual({ google: false, magicLink: true, dev: true });
    // A private route now works.
    const notes = await fetch(`${t.url}/api/settings`, { headers: { cookie: cookie! } });
    expect(notes.status).not.toBe(401);
  });

  it('stores only a hash of the token', async () => {
    const link = await requestLink(t, 'hash@example.com');
    const token = tokenOf(link);
    const rows = t.ctx.db.prepare('SELECT token_hash FROM magic_links WHERE email = ?').all('hash@example.com') as { token_hash: string }[];
    expect(rows.map((r) => r.token_hash)).toContain(sha256(token));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('a reused token redirects to /signin?error=link', async () => {
    const link = await requestLink(t, 'reuse@example.com');
    expect((await verify(t, tokenOf(link))).status).toBe(302);
    const again = await verify(t, tokenOf(link));
    expect(again.status).toBe(302);
    expect(again.headers.get('location')).toBe('/signin?error=link');
    expect(cookieFrom(again)).toBeNull();
  });

  it('an expired token redirects to /signin?error=link', async () => {
    const link = await requestLink(t, 'late@example.com');
    const token = tokenOf(link);
    t.ctx.db.prepare('UPDATE magic_links SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1, sha256(token));
    const res = await verify(t, token);
    expect(res.headers.get('location')).toBe('/signin?error=link');
    expect(cookieFrom(res)).toBeNull();
  });

  it('unknown, missing and junk tokens fail calmly', async () => {
    for (const q of ['?token=' + 'x'.repeat(43), '', '?token=', '?token=a&token=b']) {
      const res = await fetch(`${t.url}/api/auth/magic/verify${q}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/signin?error=link');
    }
  });

  it('redirectTo=https://evil.com falls back to /', async () => {
    for (const evil of ['https://evil.com', '//evil.com/x', '/\\evil.com']) {
      const link = await requestLink(t, `redir${evil.length}@example.com`, evil);
      const res = await verify(t, tokenOf(link));
      expect(res.headers.get('location')).toBe('/');
    }
  });

  it('keeps a same-origin redirect with its query', async () => {
    const link = await requestLink(t, 'deep@example.com', '/n/abc123?t=th1');
    const res = await verify(t, tokenOf(link));
    expect(res.headers.get('location')).toBe('/n/abc123?t=th1');
  });

  it('creates the user once and reuses it', async () => {
    const a = await verify(t, tokenOf(await requestLink(t, 'same@example.com')));
    const b = await verify(t, tokenOf(await requestLink(t, 'SAME@example.com')));
    const ua = await me(t, cookieFrom(a));
    const ub = await me(t, cookieFrom(b));
    expect(ua.user!.id).toBe(ub.user!.id);
    const n = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get('same@example.com') as { n: number };
    expect(n.n).toBe(1);
  });

  it('rejects an invalid email with 400', async () => {
    const r = await t.anon.post('/api/auth/magic/request', { email: 'not-an-email' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('bad_request');
  });

  it('a new sign-in replaces the session the browser carried (no fixation)', async () => {
    const first = cookieFrom(await verify(t, tokenOf(await requestLink(t, 'fix@example.com'))))!;
    const res = await fetch(`${t.url}/api/auth/magic/verify?token=${tokenOf(await requestLink(t, 'fix@example.com'))}`, {
      redirect: 'manual', headers: { cookie: first },
    });
    const second = cookieFrom(res)!;
    expect(second).not.toBe(first);
    expect((await me(t, first)).user).toBeNull();
    expect((await me(t, second)).user?.email).toBe('fix@example.com');
  });
});

describe('sessions', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(); });
  afterAll(async () => { await t.close(); });

  it('stores sha256(token), never the token', async () => {
    const c = await t.login('store@example.com');
    const token = decodeURIComponent(c.cookie.split('=')[1]);
    const row = t.ctx.db.prepare('SELECT id_hash FROM sessions WHERE user_id = ?').get(c.userId) as { id_hash: string };
    expect(row.id_hash).toBe(sha256(token));
  });

  it('expired sessions → 401 and the row is removed', async () => {
    const c = await t.login('expired@example.com');
    expect((await c.get('/api/settings')).status).not.toBe(401);
    t.ctx.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, c.userId);
    const r = await c.get('/api/notes');
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('unauthorized');
    expect((await c.get('/api/auth/me')).body.user).toBeNull();
    const n = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(c.userId) as { n: number };
    expect(n.n).toBe(0);
  });

  it('a stale cookie is cleared on 401', async () => {
    const c = await t.login('stale@example.com');
    t.ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(c.userId);
    const res = await c.fetch('/api/notes');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^${SESSION_COOKIE}=;.*Max-Age=0`));
  });

  it('slides: an hour-old session gets a fresh expiry and cookie', async () => {
    const c = await t.login('slide@example.com');
    const old = Date.now() - 2 * 3600_000;
    t.ctx.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE user_id = ?').run(old, old + 86400_000, c.userId);
    const res = await c.fetch('/api/auth/me');
    expect(res.headers.get('set-cookie')).toContain(`${SESSION_COOKIE}=`);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=2592000');
    const row = t.ctx.db.prepare('SELECT last_seen_at, expires_at FROM sessions WHERE user_id = ?').get(c.userId) as { last_seen_at: number; expires_at: number };
    expect(row.last_seen_at).toBeGreaterThan(old);
    expect(row.expires_at).toBeGreaterThan(Date.now() + 29 * 86400_000);
    // Within the hour nothing is rewritten.
    const again = await c.fetch('/api/auth/me');
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('sign-out deletes the session and clears the cookie', async () => {
    const c = await t.login('out@example.com');
    const res = await c.fetch('/api/auth/signout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await c.get('/api/notes')).status).toBe(401);
    expect((await c.get('/api/auth/me')).body.user).toBeNull();
  });

  it('garbage cookies are just signed out', async () => {
    for (const cookie of [`${SESSION_COOKIE}=`, `${SESSION_COOKIE}=${'z'.repeat(500)}`, `${SESSION_COOKIE}=%E0%A4%A`]) {
      const r = await fetch(`${t.url}/api/auth/me`, { headers: { cookie } });
      expect(r.status).toBe(200);
      expect(((await r.json()) as { user: unknown }).user).toBeNull();
    }
  });
});

describe('rate limits', () => {
  let t: TestServer;
  beforeEach(async () => { t = await startTestServer(); });
  afterEach(async () => { await t.close(); });

  it('5 links per email per window, then 429', async () => {
    for (let i = 0; i < 5; i++) expect((await t.anon.post('/api/auth/magic/request', { email: 'busy@example.com' })).status).toBe(200);
    const r = await t.anon.post('/api/auth/magic/request', { email: 'Busy@Example.com' });
    expect(r.status).toBe(429);
    expect(r.body.error).toBe('rate_limited');
    // A different address from the same IP is still fine.
    expect((await t.anon.post('/api/auth/magic/request', { email: 'other@example.com' })).status).toBe(200);
  });

  it('20 links per IP per window, then 429', async () => {
    for (let i = 0; i < 20; i++) expect((await t.anon.post('/api/auth/magic/request', { email: `p${i}@example.com` })).status).toBe(200);
    expect((await t.anon.post('/api/auth/magic/request', { email: 'p99@example.com' })).status).toBe(429);
  });
});

// ---------- production gating ----------

describe('production mode', () => {
  it('dev-login is 404 and magic links are off without the env flags', async () => {
    const t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 's' });
    try {
      expect((await t.anon.post('/api/auth/dev-login', { email: 'a@example.com' })).status).toBe(404);
      expect((await t.anon.post('/api/auth/magic/request', { email: 'a@example.com' })).status).toBe(404);
      const v = await fetch(`${t.url}/api/auth/magic/verify?token=${'x'.repeat(43)}`, { redirect: 'manual' });
      expect(v.headers.get('location')).toBe('/signin?error=link');
      expect((await t.anon.get('/api/auth/google/start')).status).toBe(404);
      expect((await t.anon.get('/api/auth/me')).body.providers).toEqual({ google: false, magicLink: false, dev: false });
    } finally { await t.close(); }
  });

  it('MAGIC_LINK_ENABLED=1 works but never returns the link', async () => {
    const t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 's', MAGIC_LINK_ENABLED: '1' });
    const sent: MailMessage[] = [];
    setMailerOverride({ async send(m) { sent.push(m); } });
    try {
      const r = await t.anon.post('/api/auth/magic/request', { email: 'prod@example.com' });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true });
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe('prod@example.com');
      const link = /https?:\/\/\S+/.exec(sent[0].text)![0];
      const res = await verify(t, tokenOf(link));
      expect(res.status).toBe(302);
      expect((await me(t, cookieFrom(res))).user?.email).toBe('prod@example.com');
    } finally { setMailerOverride(undefined); await t.close(); }
  });

  it('a failing mailer gives a calm 502', async () => {
    const t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 's', MAGIC_LINK_ENABLED: '1' });
    setMailerOverride({ async send() { throw new Error('smtp down'); } });
    try {
      const r = await t.anon.post('/api/auth/magic/request', { email: 'prod@example.com' });
      expect(r.status).toBe(502);
      expect(r.body.error).toBe('mail_failed');
    } finally { setMailerOverride(undefined); await t.close(); }
  });

  it('ENABLE_DEV_LOGIN=1 re-enables dev-login and the dev link (e2e server)', async () => {
    const t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 's', MAGIC_LINK_ENABLED: '1', ENABLE_DEV_LOGIN: '1' });
    setMailerOverride(null);
    try {
      expect((await t.anon.post('/api/auth/dev-login', { email: 'a@example.com' })).status).toBe(200);
      const r = await t.anon.post('/api/auth/magic/request', { email: 'b@example.com' });
      expect(typeof r.body.devLink).toBe('string');
    } finally { setMailerOverride(undefined); await t.close(); }
  });

  it('sets Secure on the cookie when PUBLIC_URL is https', async () => {
    const t = await startTestServer({ PUBLIC_URL: 'https://notes.example.com' });
    try {
      const r = await fetch(`${t.url}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 's@example.com' }) });
      expect(r.headers.get('set-cookie')).toContain('Secure');
    } finally { await t.close(); }
  });
});

// ---------- Google ----------

interface FakeGoogle {
  url: string;
  close(): Promise<void>;
  /** Claims for the next token response; `nonce` is filled from the auth request unless set. */
  claims: Record<string, unknown>;
  header: Record<string, unknown>;
  signWith: KeyObject;
  lastTokenRequest: URLSearchParams | null;
  tokenStatus: number;
  jwksHits: number;
}

const KID = 'test-key-1';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

function signJwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: KeyObject): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${enc(header)}.${enc(claims)}`;
  const sig = createSign('RSA-SHA256').update(input).sign(key).toString('base64url');
  return `${input}.${sig}`;
}

async function startFakeGoogle(clientId: string): Promise<FakeGoogle> {
  const codes = new Map<string, { verifier: string }>();
  const fake: FakeGoogle = {
    url: '', claims: {}, header: { alg: 'RS256', kid: KID, typ: 'JWT' }, signWith: privateKey,
    lastTokenRequest: null, tokenStatus: 200, jwksHits: 0, close: async () => {},
  };
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/oauth2/v3/certs') {
      fake.jwksHits += 1;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'public, max-age=3600');
      res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] }));
      return;
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        const p = new URLSearchParams(raw);
        fake.lastTokenRequest = p;
        const code = p.get('code') ?? '';
        const entry = codes.get(code);
        // Real Google checks: code known, PKCE verifier matches the challenge, client secret.
        const ok = entry && p.get('client_id') === clientId && p.get('client_secret') === 'shh' &&
          p.get('grant_type') === 'authorization_code' && pkceChallenge(p.get('code_verifier') ?? '') === code.split('.')[1];
        if (fake.tokenStatus !== 200 || !ok) {
          res.statusCode = fake.tokenStatus !== 200 ? fake.tokenStatus : 400;
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        codes.delete(code);
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: 'https://accounts.google.com', aud: clientId, azp: clientId, sub: '1000001',
          email: 'g@example.com', email_verified: true, name: 'Grace G', picture: 'https://lh3.example.com/p.png',
          iat: now, exp: now + 3600, nonce: nonceFor(p.get('code_verifier') ?? ''), ...fake.claims,
        };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ access_token: 'at', token_type: 'Bearer', expires_in: 3599, id_token: signJwt(fake.header, claims, fake.signWith) }));
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise((r) => server.close(() => r()));
  // Codes are "<random>.<challenge>" so the fake can check PKCE without shared state.
  (fake as FakeGoogle & { issueCode(challenge: string): string }).issueCode = (challenge: string) => {
    const c = `${Math.random().toString(36).slice(2)}.${challenge}`;
    codes.set(c, { verifier: '' });
    return c;
  };
  return fake;
}

describe('Google OAuth', () => {
  const CLIENT_ID = 'client-123.apps.googleusercontent.com';
  let t: TestServer;
  let g: FakeGoogle & { issueCode(challenge: string): string };

  beforeAll(async () => {
    g = (await startFakeGoogle(CLIENT_ID)) as typeof g;
    t = await startTestServer({
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: 'shh',
      GOOGLE_AUTH_URL: `${g.url}/auth`,
      GOOGLE_TOKEN_URL: `${g.url}/token`,
    });
  });
  afterAll(async () => { await t.close(); await g.close(); });
  beforeEach(() => {
    g.claims = {}; g.header = { alg: 'RS256', kid: KID, typ: 'JWT' }; g.signWith = privateKey; g.tokenStatus = 200;
  });

  async function start(redirectTo?: string) {
    const res = await fetch(`${t.url}/api/auth/google/start${redirectTo ? `?redirectTo=${encodeURIComponent(redirectTo)}` : ''}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    return { res, loc, state: loc.searchParams.get('state')!, challenge: loc.searchParams.get('code_challenge')! };
  }
  async function callback(qs: string, cookie?: string) {
    return fetch(`${t.url}/api/auth/google/callback?${qs}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  }
  async function signIn(redirectTo?: string) {
    const s = await start(redirectTo);
    const code = g.issueCode(s.challenge);
    return callback(`code=${encodeURIComponent(code)}&state=${encodeURIComponent(s.state)}`);
  }

  it('/me advertises google', async () => {
    expect((await me(t, null)).providers.google).toBe(true);
  });

  it('start returns a 302 to Google with state, PKCE S256 and the right params', async () => {
    const { loc, state, challenge } = await start('/n/xyz');
    expect(loc.origin + loc.pathname).toBe(`${g.url}/auth`);
    const p = loc.searchParams;
    expect(p.get('client_id')).toBe(CLIENT_ID);
    expect(p.get('redirect_uri')).toBe(`${t.config.publicUrl}/api/auth/google/callback`);
    expect(p.get('response_type')).toBe('code');
    expect(p.get('scope')).toBe('openid email profile');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('prompt')).toBe('select_account');
    const row = t.ctx.db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state) as { code_verifier: string; redirect_to: string; expires_at: number; created_at: number };
    expect(row).toBeTruthy();
    expect(challenge).toBe(createHash('sha256').update(row.code_verifier).digest('base64url'));
    expect(p.get('nonce')).toBe(nonceFor(row.code_verifier));
    expect(row.code_verifier.length).toBeGreaterThanOrEqual(43);
    expect(row.redirect_to).toBe('/n/xyz');
    expect(row.expires_at - row.created_at).toBe(10 * 60_000);
  });

  it('a wrong state fails without a session', async () => {
    const s = await start();
    const res = await callback(`code=${encodeURIComponent(g.issueCode(s.challenge))}&state=nope`);
    expect(res.headers.get('location')).toBe('/signin?error=google');
    expect(cookieFrom(res)).toBeNull();
  });

  it('the right state creates the user, links google_sub and signs in', async () => {
    const res = await signIn('/n/after');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/n/after');
    const m = await me(t, cookieFrom(res));
    expect(m.user?.email).toBe('g@example.com');
    expect(m.user?.displayName).toBe('Grace G');
    const row = t.ctx.db.prepare('SELECT google_sub, avatar_url FROM users WHERE email = ?').get('g@example.com') as { google_sub: string; avatar_url: string };
    expect(row.google_sub).toBe('1000001');
    expect(row.avatar_url).toBe('https://lh3.example.com/p.png');
    // The token exchange sent the code verifier, secret and redirect URI.
    expect(g.lastTokenRequest?.get('redirect_uri')).toBe(`${t.config.publicUrl}/api/auth/google/callback`);
    expect(g.lastTokenRequest?.get('code_verifier')).toBeTruthy();
  });

  it('a state is single use', async () => {
    const s = await start();
    const code = g.issueCode(s.challenge);
    expect((await callback(`code=${code}&state=${s.state}`)).headers.get('location')).toBe('/');
    const replay = await callback(`code=${g.issueCode(s.challenge)}&state=${s.state}`);
    expect(replay.headers.get('location')).toBe('/signin?error=google');
  });

  it('an expired state fails', async () => {
    const s = await start();
    t.ctx.db.prepare('UPDATE oauth_states SET expires_at = ? WHERE state = ?').run(Date.now() - 1, s.state);
    const res = await callback(`code=${g.issueCode(s.challenge)}&state=${s.state}`);
    expect(res.headers.get('location')).toBe('/signin?error=google');
  });

  it('signing in again finds the same user by google_sub, even after an email change', async () => {
    g.claims = { sub: 'sub-stable', email: 'first@example.com' };
    const a = await me(t, cookieFrom(await signIn()));
    g.claims = { sub: 'sub-stable', email: 'renamed@example.com' };
    const b = await me(t, cookieFrom(await signIn()));
    expect(b.user!.id).toBe(a.user!.id);
  });

  it('links an existing email account instead of creating a duplicate', async () => {
    const existing = await t.login('linked@example.com', 'Lin');
    g.claims = { sub: 'sub-linked', email: 'Linked@Example.com', name: 'Other Name' };
    const m = await me(t, cookieFrom(await signIn()));
    expect(m.user!.id).toBe(existing.userId);
    expect(m.user!.displayName).toBe('Lin'); // keeps the name they chose
    const row = t.ctx.db.prepare('SELECT google_sub FROM users WHERE id = ?').get(existing.userId) as { google_sub: string };
    expect(row.google_sub).toBe('sub-linked');
  });

  it('refuses an email already linked to a different Google account', async () => {
    g.claims = { sub: 'sub-A', email: 'taken@example.com' };
    expect((await signIn()).headers.get('location')).toBe('/');
    g.claims = { sub: 'sub-B', email: 'taken@example.com' };
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
  });

  it.each([
    ['aud mismatch', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['aud array without us', { aud: ['a', 'b'] }],
    ['azp mismatch', { azp: 'other-client' }],
    ['wrong issuer', { iss: 'https://evil.example.com' }],
    ['expired', { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ['issued in the future', { iat: Math.floor(Date.now() / 1000) + 3600 }],
    ['email not verified', { email_verified: false }],
    ['email_verified missing', { email_verified: undefined }],
    ['nonce mismatch', { nonce: 'replayed' }],
    ['no email', { email: undefined }],
  ])('rejects %s', async (_name, claims) => {
    g.claims = { sub: `sub-${_name}`, email: `${String(_name).replace(/\W/g, '')}@example.com`, ...claims };
    const res = await signIn();
    expect(res.headers.get('location')).toBe('/signin?error=google');
    expect(cookieFrom(res)).toBeNull();
  });

  it('rejects a token signed with another key', async () => {
    g.signWith = otherKey;
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
  });

  it('rejects alg=none and HS256', async () => {
    g.header = { alg: 'none', kid: KID };
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
    g.header = { alg: 'HS256', kid: KID };
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
  });

  it('rejects an unknown kid', async () => {
    g.header = { alg: 'RS256', kid: 'rotated-away' };
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
  });

  it('token endpoint errors and a cancelled consent go back to sign-in', async () => {
    g.tokenStatus = 500;
    expect((await signIn()).headers.get('location')).toBe('/signin?error=google');
    const s = await start();
    const res = await callback(`error=access_denied&state=${s.state}`);
    expect(res.headers.get('location')).toBe('/signin?error=google');
    // The state was burned by the cancel.
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_states WHERE state = ?').get(s.state)).toEqual({ n: 0 });
  });

  it('a wrong PKCE verifier is refused by the token endpoint', async () => {
    const s = await start();
    const res = await callback(`code=${encodeURIComponent(g.issueCode('not-the-challenge'))}&state=${s.state}`);
    expect(res.headers.get('location')).toBe('/signin?error=google');
  });

  it('open redirects through redirectTo fall back to /', async () => {
    expect((await signIn('https://evil.com')).headers.get('location')).toBe('/');
    expect((await signIn('//evil.com')).headers.get('location')).toBe('/');
  });

  it('caches the JWKS between sign-ins', async () => {
    clearJwksCache();
    const before = g.jwksHits;
    await signIn();
    await signIn();
    expect(g.jwksHits - before).toBe(1);
  });
});

describe('Google not configured', () => {
  it('start and callback are 404', async () => {
    const t = await startTestServer();
    try {
      expect((await t.anon.get('/api/auth/google/start')).status).toBe(404);
      expect((await t.anon.get('/api/auth/google/callback?code=a&state=b')).status).toBe(404);
    } finally { await t.close(); }
  });
});

describe('verifyIdToken (unit)', () => {
  const now = Date.now();
  const base = { iss: 'accounts.google.com', aud: 'cid', sub: 's1', email: 'U@Example.com', email_verified: 'true', exp: Math.floor(now / 1000) + 60, nonce: 'n1' };
  const keyFor = async (kid: string) => (kid === KID ? publicKey : null);

  it('returns a normalised identity', async () => {
    const id = await verifyIdToken(signJwt({ alg: 'RS256', kid: KID }, { ...base, picture: 'http://insecure/p.png' }, privateKey), { clientId: 'cid', nonce: 'n1', nowMs: now, keyFor });
    expect(id).toEqual({ sub: 's1', email: 'u@example.com', name: null, picture: null });
  });

  it('allows 60s of clock skew on exp', async () => {
    const tok = signJwt({ alg: 'RS256', kid: KID }, { ...base, exp: Math.floor(now / 1000) - 30 }, privateKey);
    await expect(verifyIdToken(tok, { clientId: 'cid', nonce: 'n1', nowMs: now, keyFor })).resolves.toBeTruthy();
  });

  it.each(['', 'a.b', 'a.b.c.d', '!!.??.**', 'e30.e30.'])('rejects malformed %j', async (tok) => {
    await expect(verifyIdToken(tok, { clientId: 'cid', nonce: 'n1', nowMs: now, keyFor })).rejects.toBeInstanceOf(GoogleAuthError);
  });

  it('rejects a tampered payload', async () => {
    const tok = signJwt({ alg: 'RS256', kid: KID }, base, privateKey).split('.');
    tok[1] = Buffer.from(JSON.stringify({ ...base, email: 'admin@example.com' })).toString('base64url');
    await expect(verifyIdToken(tok.join('.'), { clientId: 'cid', nonce: 'n1', nowMs: now, keyFor })).rejects.toMatchObject({ reason: 'bad_signature' });
  });

  it('uses Google’s JWKS by default and the token server’s origin otherwise', () => {
    const cfg = { clientId: 'c', clientSecret: 's', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token' };
    expect(jwksUrlFor(cfg, {})).toBe('https://www.googleapis.com/oauth2/v3/certs');
    expect(jwksUrlFor({ ...cfg, tokenUrl: 'http://127.0.0.1:9/token' }, {})).toBe('http://127.0.0.1:9/oauth2/v3/certs');
    expect(jwksUrlFor(cfg, { GOOGLE_JWKS_URL: 'https://keys.example.com/jwks' })).toBe('https://keys.example.com/jwks');
  });

  it('an unreachable JWKS fails closed', async () => {
    clearJwksCache();
    const tok = signJwt({ alg: 'RS256', kid: KID }, base, privateKey);
    await expect(verifyIdToken(tok, { clientId: 'cid', nonce: 'n1', nowMs: now, keyFor: jwksResolver('http://127.0.0.1:1/certs') }))
      .rejects.toMatchObject({ reason: 'jwks_unreachable' });
  });
});

// ---------- SMTP ----------

interface FakeSmtp {
  port: number;
  messages: { from: string; to: string[]; data: string; auth: string | null }[];
  transcript: string[];
  close(): Promise<void>;
}

async function startFakeSmtp(o: { requireAuth?: string; advertiseStartTls?: boolean } = {}): Promise<FakeSmtp> {
  const fake: FakeSmtp = { port: 0, messages: [], transcript: [], close: async () => {} };
  const sockets = new Set<Socket>();
  const server: TcpServer = createTcpServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    let buf = '';
    let inData = false;
    let cur = { from: '', to: [] as string[], data: '', auth: null as string | null };
    const say = (s: string) => sock.write(s + '\r\n');
    say('220 fake.smtp ready');
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            fake.messages.push(cur);
            cur = { from: '', to: [], data: '', auth: cur.auth };
            say('250 2.0.0 queued');
          } else cur.data += line + '\r\n';
          continue;
        }
        fake.transcript.push(line);
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) {
          sock.write(`250-fake.smtp\r\n${o.advertiseStartTls ? '250-STARTTLS\r\n' : ''}250-AUTH PLAIN\r\n250 8BITMIME\r\n`);
        } else if (up.startsWith('AUTH PLAIN ')) {
          const decoded = Buffer.from(line.slice(11), 'base64').toString('utf8');
          cur.auth = decoded;
          if (o.requireAuth && decoded !== o.requireAuth) say('535 5.7.8 bad credentials');
          else say('235 2.7.0 ok');
        } else if (up.startsWith('MAIL FROM:')) {
          if (o.requireAuth && cur.auth !== o.requireAuth) { say('530 auth required'); continue; }
          cur.from = line.slice(10); say('250 ok');
        } else if (up.startsWith('RCPT TO:')) { cur.to.push(line.slice(8)); say('250 ok'); }
        else if (up === 'DATA') { inData = true; say('354 go ahead'); }
        else if (up === 'QUIT') { say('221 bye'); sock.end(); }
        else say('502 unknown');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  fake.port = (server.address() as AddressInfo).port;
  fake.close = () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); });
  return fake;
}

function decodeBody(data: string): string {
  const [, body] = data.split('\r\n\r\n');
  return Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8');
}

describe('SMTP mailer', () => {
  it('reads its config from env', () => {
    expect(smtpConfigFromEnv({})).toBeNull();
    expect(() => smtpConfigFromEnv({ SMTP_HOST: 'mail.example.com' })).toThrow(/SMTP_FROM/);
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.c' })).toMatchObject({ port: 587, secure: false, user: null });
    expect(smtpConfigFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.c', SMTP_PORT: '465' })).toMatchObject({ port: 465, secure: true });
    // Empty values from a copied .env.example mean the defaults, not port 0 or "not secure".
    const blank = { SMTP_PORT: '', SMTP_SECURE: '', SMTP_USER: '', SMTP_PASS: '', SMTP_ALLOW_INSECURE: '', SMTP_TIMEOUT_MS: '' };
    expect(smtpConfigFromEnv({ ...blank, SMTP_HOST: '', SMTP_FROM: '' })).toBeNull();
    expect(smtpConfigFromEnv({ ...blank, SMTP_HOST: 'h', SMTP_FROM: 'a@b.c' })).toMatchObject({ port: 587, secure: false, user: null, pass: null, timeoutMs: 15000 });
    expect(smtpConfigFromEnv({ ...blank, SMTP_HOST: 'h', SMTP_FROM: 'a@b.c', SMTP_PORT: '465' })).toMatchObject({ port: 465, secure: true });
  });

  it('builds a clean MIME message and refuses header injection', () => {
    const mime = buildMime('Notes <no-reply@example.com>', { to: 'a@example.com', subject: 'Hi — there', text: 'line\r\n.dot' });
    expect(mime).toContain('From: Notes <no-reply@example.com>');
    expect(mime).toContain('To: <a@example.com>');
    expect(mime).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(mime).toMatch(/Message-ID: <[0-9a-f]+@example\.com>/);
    expect(() => buildMime('x@y.z', { to: 'a@b.c\r\nBcc: v@w.x', subject: 's', text: 't' })).toThrow(/injection/);
    expect(dotStuff('a\n.b\r\n..c')).toBe('a\r\n..b\r\n...c');
    expect(envelopeAddress('Name <n@example.com>')).toBe('n@example.com');
    expect(envelopeAddress('n@example.com')).toBe('n@example.com');
  });

  it('delivers over SMTP with AUTH PLAIN', async () => {
    const smtp = await startFakeSmtp({ requireAuth: '\u0000user\u0000pass' });
    try {
      const mailer = createSmtpMailer({ host: '127.0.0.1', port: smtp.port, secure: false, user: 'user', pass: 'pass', from: 'Notes <no-reply@example.com>', allowInsecure: false, timeoutMs: 5000 });
      await mailer.send(magicLinkEmail('ada@example.com', 'http://localhost/api/auth/magic/verify?token=abc'));
      expect(smtp.messages).toHaveLength(1);
      const msg = smtp.messages[0];
      expect(msg.from).toBe('<no-reply@example.com>');
      expect(msg.to).toEqual(['<ada@example.com>']);
      expect(decodeBody(msg.data)).toContain('http://localhost/api/auth/magic/verify?token=abc');
      expect(smtp.transcript.at(-1)).toBe('QUIT');
    } finally { await smtp.close(); }
  });

  it('surfaces bad credentials as an error', async () => {
    const smtp = await startFakeSmtp({ requireAuth: '\u0000user\u0000right' });
    try {
      const mailer = createSmtpMailer({ host: '127.0.0.1', port: smtp.port, secure: false, user: 'user', pass: 'wrong', from: 'a@example.com', allowInsecure: false, timeoutMs: 5000 });
      await expect(mailer.send({ to: 'b@example.com', subject: 's', text: 't' })).rejects.toThrow(/AUTH failed: 535/);
      expect(smtp.messages).toHaveLength(0);
    } finally { await smtp.close(); }
  });

  it('refuses cleartext (no STARTTLS) to a non-loopback host unless allowed', async () => {
    const smtp = await startFakeSmtp();
    try {
      // 0.0.0.0 reaches the local listener on Linux but is not treated as loopback.
      const cfg = { host: '0.0.0.0', port: smtp.port, secure: false, user: 'u', pass: 'p', from: 'a@example.com', allowInsecure: false, timeoutMs: 5000 };
      await expect(createSmtpMailer(cfg).send({ to: 'b@example.com', subject: 's', text: 't' })).rejects.toThrow(/cleartext/);
      expect(smtp.messages).toHaveLength(0);
      expect(smtp.transcript.some((l) => l.startsWith('AUTH'))).toBe(false); // credentials never sent
      await createSmtpMailer({ ...cfg, allowInsecure: true }).send({ to: 'b@example.com', subject: 's', text: 't' });
      expect(smtp.messages).toHaveLength(1);
    } finally { await smtp.close(); }
  });

  it('fails fast when nothing listens', async () => {
    const mailer = createSmtpMailer({ host: '127.0.0.1', port: 1, secure: false, user: null, pass: null, from: 'a@example.com', allowInsecure: false, timeoutMs: 2000 });
    await expect(mailer.send({ to: 'b@example.com', subject: 's', text: 't' })).rejects.toThrow();
  });

  it('the magic-link route sends through the real SMTP client end to end', async () => {
    const smtp = await startFakeSmtp();
    const t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 's', MAGIC_LINK_ENABLED: '1' });
    setMailerOverride(createSmtpMailer({ host: '127.0.0.1', port: smtp.port, secure: false, user: null, pass: null, from: 'Notes <no-reply@example.com>', allowInsecure: false, timeoutMs: 5000 }));
    try {
      const r = await t.anon.post('/api/auth/magic/request', { email: 'mail@example.com', redirectTo: '/library' });
      expect(r.body).toEqual({ ok: true });
      const link = /https?:\/\/\S+/.exec(decodeBody(smtp.messages[0].data))![0];
      const res = await verify(t, tokenOf(link));
      expect(res.headers.get('location')).toBe('/library');
      expect((await me(t, cookieFrom(res))).user?.email).toBe('mail@example.com');
    } finally { setMailerOverride(undefined); await t.close(); await smtp.close(); }
  });
});
