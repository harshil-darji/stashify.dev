// OWNER: Slice A (auth server). Automatic sign-in: each mode, owner-only resolution, the Host
// allowlist, cross-site requests, proxies with and without TRUST_PROXY, and that a session wins.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { request as httpRequest } from 'node:http';
import type { Request } from 'express';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { setInstanceSetting, deleteInstanceSetting } from '../../server/settings/instance';
import {
  SIGN_IN_MODE_KEY, autoSignInUser, qualifiesForAutoSignIn, signInMode, storedSignInMode, setupPasswordOptional,
} from '../../server/auth/autoSignIn';
import type { Ctx } from '../../server/lib/http';
import type { SignInMode } from '../../shared/auth';

interface Raw { status: number; body: any; setCookie: string[] }

/** A raw HTTP call, so Host and Sec-Fetch-* can be set freely. */
function raw(t: TestServer, method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Raw> {
  const u = new URL(t.url);
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = httpRequest({
      host: u.hostname, port: u.port, method, path,
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) } : {}), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let parsed: unknown = text;
        try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode ?? 0, body: parsed, setCookie: Array.isArray(sc) ? sc : [] });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const setMode = (t: TestServer, mode: SignInMode | null) => {
  if (mode) setInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY, mode, Date.now());
  else deleteInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY);
};

/** A fake request for the pure checks (any peer address). */
function fakeReq(o: { peer?: string; headers?: Record<string, string>; method?: string } = {}): Request {
  return { method: o.method ?? 'GET', headers: { host: 'localhost:8787', ...(o.headers ?? {}) }, socket: { remoteAddress: o.peer ?? '127.0.0.1' } } as unknown as Request;
}

describe('sign-in mode setting', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(); });
  afterAll(() => t.close());

  it('defaults to always and ignores an unreadable stored value', () => {
    expect(storedSignInMode(t.ctx)).toBe('always');
    setInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY, 'sometimes', Date.now());
    expect(signInMode(t.ctx)).toBe('always');
    setMode(t, 'home');
    expect(signInMode(t.ctx)).toBe('home');
    setMode(t, null);
  });

  it('SIGN_IN_MODE wins over the stored value', async () => {
    const e = await startTestServer({ SIGN_IN_MODE: 'never' });
    try {
      setMode(e, 'always');
      expect(storedSignInMode(e.ctx)).toBe('always');
      expect(signInMode(e.ctx)).toBe('never');
    } finally {
      await e.close();
    }
  });
});

describe('who qualifies for automatic sign-in', () => {
  const ctxWith = (mode: SignInMode, signIn: Partial<NonNullable<Ctx['config']['signIn']>> = {}): Ctx => ({
    db: null as never,
    now: Date.now,
    config: { publicUrl: 'https://notes.example.org', signIn: { mode, trustProxyHeaders: false, trustedHosts: [], ...signIn } } as Ctx['config'],
  });

  it('always: nobody', () => {
    expect(qualifiesForAutoSignIn(ctxWith('always'), fakeReq())).toBe(false);
  });

  it('home: home peers on a trusted host', () => {
    const c = ctxWith('home');
    for (const peer of ['127.0.0.1', '::1', '::ffff:192.168.1.4', '10.2.3.4', '100.64.1.1', 'fd00::2', 'fe80::9']) {
      expect(qualifiesForAutoSignIn(c, fakeReq({ peer }))).toBe(true);
    }
    for (const peer of ['203.0.113.7', '::ffff:8.8.8.8', '2001:db8::1', '', 'garbage']) {
      expect(qualifiesForAutoSignIn(c, fakeReq({ peer }))).toBe(false);
    }
  });

  it('home and never: the Host must be trusted (DNS rebinding)', () => {
    for (const mode of ['home', 'never'] as const) {
      const c = ctxWith(mode, { trustedHosts: ['writer.example.net'] });
      for (const host of ['localhost:8787', '192.168.1.10:8787', 'nas.local', 'notes.example.org', 'writer.example.net']) {
        expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { host } }))).toBe(true);
      }
      for (const host of ['evil.example.com', 'attacker.test:8787', '8.8.8.8', '']) {
        expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { host } }))).toBe(false);
      }
      expect(qualifiesForAutoSignIn(c, { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request)).toBe(false);
    }
  });

  it('never: any peer on a trusted host, even through a proxy', () => {
    const c = ctxWith('never');
    expect(qualifiesForAutoSignIn(c, fakeReq({ peer: '203.0.113.7', headers: { host: 'notes.example.org' } }))).toBe(true);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { host: 'notes.example.org', 'x-forwarded-for': '198.51.100.3' } }))).toBe(true);
  });

  it('home: forwarding headers fail closed without TRUST_PROXY', () => {
    const c = ctxWith('home');
    for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'fly-client-ip', 'x-client-ip']) {
      expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { [h]: h === 'forwarded' ? 'for=127.0.0.1' : '127.0.0.1' } }))).toBe(false);
    }
  });

  it('home with TRUST_PROXY: judged by the forwarded client', () => {
    const c = ctxWith('home', { trustProxyHeaders: true });
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'x-forwarded-for': '192.168.1.30' } }))).toBe(true);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { forwarded: 'for="[fd00::7]"' } }))).toBe(true);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'x-forwarded-for': '198.51.100.3' } }))).toBe(false);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'x-forwarded-for': '192.168.1.30, 198.51.100.3' } }))).toBe(false);
  });

  it('cross-site requests are refused, except a top-level page load', () => {
    const c = ctxWith('home');
    for (const site of ['same-origin', 'same-site', 'none']) {
      expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': site } }))).toBe(true);
    }
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' } }))).toBe(false);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' } }))).toBe(false);
    expect(qualifiesForAutoSignIn(c, fakeReq({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }))).toBe(false);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' } }))).toBe(false);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }))).toBe(true);
    expect(qualifiesForAutoSignIn(c, fakeReq({ headers: { 'sec-fetch-site': 'weird' } }))).toBe(false);
  });

  it('setup may skip the password only where it would sign in automatically', () => {
    expect(setupPasswordOptional(ctxWith('always', { mode: null }), fakeReq())).toBe(true);
    expect(setupPasswordOptional(ctxWith('always', { mode: null }), fakeReq({ peer: '203.0.113.7' }))).toBe(false);
    expect(setupPasswordOptional(ctxWith('always', { mode: null }), fakeReq({ headers: { 'x-forwarded-for': '10.0.0.1' } }))).toBe(false);
    expect(setupPasswordOptional(ctxWith('always'), fakeReq())).toBe(false);
    expect(setupPasswordOptional(ctxWith('never'), fakeReq({ peer: '203.0.113.7' }))).toBe(true);
  });
});

describe('automatic sign-in over HTTP', () => {
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;
  beforeAll(async () => {
    t = await startTestServer();
    owner = await t.login('owner@example.com', 'Olive');
    member = await t.login('member@example.com', 'Mem');
  });
  afterAll(() => t.close());

  it('always: no cookie means signed out', async () => {
    setMode(t, 'always');
    expect((await raw(t, 'GET', '/api/notes')).status).toBe(401);
    expect((await raw(t, 'GET', '/api/auth/me')).body.user).toBeNull();
  });

  it('home: a local request is the owner, with no cookie set', async () => {
    setMode(t, 'home');
    const r = await raw(t, 'GET', '/api/notes');
    expect(r.status).toBe(200);
    expect(r.setCookie).toEqual([]);
    const me = await raw(t, 'GET', '/api/auth/me');
    expect(me.body.user.id).toBe(owner.userId);
    expect(me.body.auth).toMatchObject({ role: 'owner', autoSignIn: true, signInMode: 'home' });
    expect(me.setCookie).toEqual([]);
    expect(autoSignInUser(t.ctx, fakeReq())?.id).toBe(owner.userId);
  });

  it('home: writes still pass the origin guard', async () => {
    setMode(t, 'home');
    const bad = await raw(t, 'POST', '/api/notes', { origin: 'https://evil.example.com' }, { title: 'x' });
    expect(bad.status).toBe(403);
    expect(bad.body.error).toBe('bad_origin');
    const form = await raw(t, 'POST', '/api/notes', { 'content-type': 'text/plain' });
    expect(form.status).toBe(415);
    const ok = await raw(t, 'POST', '/api/notes', {}, { title: 'From home' });
    expect(ok.status).toBe(201);
  });

  it('home: an untrusted Host, a proxy header or a cross-site fetch is not signed in', async () => {
    setMode(t, 'home');
    expect((await raw(t, 'GET', '/api/notes', { host: 'rebind.attacker.test' })).status).toBe(401);
    expect((await raw(t, 'GET', '/api/notes', { 'x-forwarded-for': '127.0.0.1' })).status).toBe(401);
    expect((await raw(t, 'GET', '/api/notes', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status).toBe(401);
    expect((await raw(t, 'GET', '/api/auth/me', { host: 'rebind.attacker.test' })).body.user).toBeNull();
  });

  it('a member keeps their own session; automatic sign-in only ever means the owner', async () => {
    setMode(t, 'never');
    const me = (await member.get('/api/auth/me')).body;
    expect(me.user.id).toBe(member.userId);
    expect(me.auth).toMatchObject({ role: 'member', autoSignIn: false });
    const anon = (await raw(t, 'GET', '/api/auth/me')).body;
    expect(anon.user.id).toBe(owner.userId);
    expect(anon.auth.role).toBe('owner');
  });

  it('a stale cookie falls back to the owner and is cleared', async () => {
    setMode(t, 'home');
    const r = await raw(t, 'GET', '/api/notes', { cookie: `${owner.cookie.split('=')[0]}=not-a-real-session` });
    expect(r.status).toBe(200);
    expect(r.setCookie.join(';')).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  });

  it('switching back to always takes effect on the next request', async () => {
    setMode(t, 'never');
    expect((await raw(t, 'GET', '/api/notes')).status).toBe(200);
    setMode(t, 'always');
    expect((await raw(t, 'GET', '/api/notes')).status).toBe(401);
    expect((await owner.get('/api/notes')).status).toBe(200);
  });

  it('pairing codes still work, made by an automatically signed-in owner', async () => {
    setMode(t, 'home');
    const made = await raw(t, 'POST', '/api/account/pairing-code', {}, {});
    expect(made.status).toBe(200);
    setMode(t, 'always');
    const redeem = await raw(t, 'POST', '/api/auth/pair/redeem', {}, { code: made.body.code });
    expect(redeem.status).toBe(200);
    expect(redeem.body.user.id).toBe(owner.userId);
    expect(redeem.setCookie.length).toBe(1);
  });

  it('before setup there is nobody to sign in as', async () => {
    const fresh = await startTestServer({ SIGN_IN_MODE: 'never' });
    try {
      const me = await raw(fresh, 'GET', '/api/auth/me');
      expect(me.body.user).toBeNull();
      expect(me.body.auth.needsSetup).toBe(true);
      expect((await raw(fresh, 'GET', '/api/notes')).status).toBe(401);
    } finally {
      await fresh.close();
    }
  });
});
