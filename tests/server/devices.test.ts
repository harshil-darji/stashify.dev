// OWNER: Slice A (auth server). Devices (sessions): list, rename, revoke, revoke others, and
// password changes (current password, recent sign-in for a first password, other sessions out).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { SESSION_COOKIE } from '../../shared/brand';
import { AUTH_ROUTES, RECENT_SIGNIN_MS } from '../../shared/auth';
import { describeUserAgent } from '../../server/auth/devices';

const PW = 'correct horse battery';
const FIREFOX_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:121.0) Gecko/20100101 Firefox/121.0';

/** Dev-login another session for the same email, with an optional User-Agent. */
async function session(t: TestServer, email: string, ua?: string): Promise<string> {
  const res = await fetch(t.url + '/api/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ua ? { 'user-agent': ua } : {}) },
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  return (res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? '').split(';')[0];
}

async function req(t: TestServer, cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(t.url + path, {
    method,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: res.headers.getSetCookie() };
}

describe('describeUserAgent', () => {
  it.each([
    [FIREFOX_MAC, 'Firefox on macOS'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', 'Chrome on Windows'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0', 'Edge on Windows'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['curl/8.4.0', 'curl'],
    ['', 'Unknown device'],
    [null, 'Unknown device'],
  ])('%j → %j', (ua, name) => { expect(describeUserAgent(ua)).toBe(name); });
});

describe('devices', () => {
  let t: TestServer;
  let a1: string;
  let a2: string;
  let bob: TestClient;
  beforeAll(async () => {
    t = await startTestServer();
    a1 = await session(t, 'ann@example.com', FIREFOX_MAC);
    a2 = await session(t, 'ann@example.com');
    bob = await t.login('bob@example.com');
  });
  afterAll(() => t.close());

  it('lists this person’s sessions, the current one first', async () => {
    const r = await req(t, a2, 'GET', AUTH_ROUTES.devices);
    expect(r.status).toBe(200);
    const devices = r.body.devices as { id: string; name: string; current: boolean; method: string }[];
    expect(devices).toHaveLength(2);
    expect(devices[0].current).toBe(true);
    expect(devices[1].current).toBe(false);
    expect(devices[1].name).toBe('Firefox on macOS');
    expect(devices.every((d) => d.method === 'dev')).toBe(true);
    expect(devices.every((d) => /^[0-9a-f]{24}$/.test(d.id))).toBe(true);
    // The token hash never leaves the server.
    const hashes = (t.ctx.db.prepare('SELECT id_hash FROM sessions').all() as { id_hash: string }[]).map((x) => x.id_hash);
    for (const h of hashes) expect(JSON.stringify(r.body)).not.toContain(h);
  });

  it('renames a device and checks the name', async () => {
    const list = (await req(t, a1, 'GET', AUTH_ROUTES.devices)).body.devices;
    const id = list[0].id;
    const r = await req(t, a1, 'PATCH', AUTH_ROUTES.device(id), { name: '  Work   laptop ' });
    expect(r.status).toBe(200);
    expect(r.body.device).toMatchObject({ id, name: 'Work laptop', current: true });
    expect((await req(t, a1, 'PATCH', AUTH_ROUTES.device(id), { name: '' })).status).toBe(400);
    expect((await req(t, a1, 'PATCH', AUTH_ROUTES.device(id), { name: 'x'.repeat(61) })).status).toBe(400);
    expect((await req(t, a2, 'GET', AUTH_ROUTES.devices)).body.devices[1].name).toBe('Work laptop');
  });

  it('someone else’s device is 404', async () => {
    const id = (await req(t, a1, 'GET', AUTH_ROUTES.devices)).body.devices[0].id;
    expect((await bob.patch(AUTH_ROUTES.device(id), { name: 'mine now' })).status).toBe(404);
    expect((await bob.del(AUTH_ROUTES.device(id))).status).toBe(404);
    expect((await bob.del(AUTH_ROUTES.device('not-a-real-device'))).status).toBe(404);
    expect((await req(t, a1, 'GET', AUTH_ROUTES.devices)).status).toBe(200);
  });

  it('revoking another device signs it out', async () => {
    const a3 = await session(t, 'ann@example.com');
    const devices = (await req(t, a1, 'GET', AUTH_ROUTES.devices)).body.devices as { id: string; current: boolean }[];
    expect(devices).toHaveLength(3);
    const a3id = (await req(t, a3, 'GET', AUTH_ROUTES.devices)).body.devices[0].id;
    const r = await req(t, a1, 'DELETE', AUTH_ROUTES.device(a3id));
    expect(r.status).toBe(204);
    expect(r.setCookie.find((c) => c.startsWith(`${SESSION_COOKIE}=`))).toBeUndefined();
    expect((await req(t, a3, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
    expect((await req(t, a1, 'GET', AUTH_ROUTES.devices)).status).toBe(200);
  });

  it('revoking the current device clears its cookie', async () => {
    const a4 = await session(t, 'ann@example.com');
    const id = (await req(t, a4, 'GET', AUTH_ROUTES.devices)).body.devices[0].id;
    const r = await req(t, a4, 'DELETE', AUTH_ROUTES.device(id));
    expect(r.status).toBe(204);
    expect(r.setCookie.find((c) => c.startsWith(`${SESSION_COOKIE}=`))).toContain('Max-Age=0');
    expect((await req(t, a4, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
  });

  it('revoke-others keeps only this device', async () => {
    const a5 = await session(t, 'ann@example.com');
    const r = await req(t, a5, 'POST', AUTH_ROUTES.revokeOthers, {});
    expect(r.status).toBe(200);
    expect(r.body.revoked).toBe(2); // a1 and a2
    expect((await req(t, a1, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
    expect((await req(t, a2, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
    expect((await req(t, a5, 'GET', AUTH_ROUTES.devices)).body.devices).toHaveLength(1);
    // Bob is untouched.
    expect((await bob.get(AUTH_ROUTES.devices)).status).toBe(200);
  });
});

describe('changing the password', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer(); });
  afterAll(() => t.close());

  const signIn = (email: string, password: string) =>
    fetch(t.url + AUTH_ROUTES.passwordSignIn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });

  it('a first password needs a recent sign-in', async () => {
    const c = await session(t, 'first@example.com');
    const real = t.ctx.now;
    t.ctx.now = () => real() + RECENT_SIGNIN_MS + 1000;
    try {
      const r = await req(t, c, 'PUT', AUTH_ROUTES.password, { password: PW });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('reauth_required');
    } finally { t.ctx.now = real; }
    expect((await req(t, c, 'PUT', AUTH_ROUTES.password, { password: 'short' })).body.error).toBe('weak_password');
    expect((await req(t, c, 'PUT', AUTH_ROUTES.password, { password: PW })).status).toBe(200);
    expect((await signIn('first@example.com', PW)).status).toBe(200);
    const m = await fetch(`${t.url}/api/auth/me`, { headers: { cookie: c } }).then((x) => x.json());
    expect(m.auth.hasPassword).toBe(true);
  });

  it('a session made from a pairing code can’t set a first password', async () => {
    const c = await session(t, 'paired@example.com');
    const code = (await req(t, c, 'POST', AUTH_ROUTES.pairingCode, {})).body.code;
    const r = await fetch(t.url + AUTH_ROUTES.pairRedeem, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    const paired = r.headers.getSetCookie()[0].split(';')[0];
    const set = await req(t, paired, 'PUT', AUTH_ROUTES.password, { password: PW });
    expect(set.status).toBe(403);
    expect(set.body.error).toBe('reauth_required');
  });

  it('changing it needs the current password and signs other devices out', async () => {
    const c1 = await session(t, 'change@example.com');
    expect((await req(t, c1, 'PUT', AUTH_ROUTES.password, { password: PW })).status).toBe(200);
    const c2 = await session(t, 'change@example.com');
    const c3 = await session(t, 'change@example.com');

    const missing = await req(t, c1, 'PUT', AUTH_ROUTES.password, { password: 'a brand new password' });
    expect(missing.status).toBe(403);
    expect(missing.body.error).toBe('wrong_password');
    expect((await req(t, c1, 'PUT', AUTH_ROUTES.password, { currentPassword: 'nope nope nope', password: 'a brand new password' })).body.error).toBe('wrong_password');

    const ok = await req(t, c1, 'PUT', AUTH_ROUTES.password, { currentPassword: PW, password: 'a brand new password' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true });
    expect((await req(t, c1, 'GET', AUTH_ROUTES.devices)).status).toBe(200);
    expect((await req(t, c2, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
    expect((await req(t, c3, 'GET', AUTH_ROUTES.devices)).status).toBe(401);
    expect((await signIn('change@example.com', PW)).status).toBe(401);
    expect((await signIn('change@example.com', 'a brand new password')).status).toBe(200);
  });

  it('signOutOthers:false keeps other devices', async () => {
    const c1 = await session(t, 'keep@example.com');
    await req(t, c1, 'PUT', AUTH_ROUTES.password, { password: PW });
    const c2 = await session(t, 'keep@example.com');
    const r = await req(t, c1, 'PUT', AUTH_ROUTES.password, { currentPassword: PW, password: 'another long password', signOutOthers: false });
    expect(r.status).toBe(200);
    expect((await req(t, c2, 'GET', AUTH_ROUTES.devices)).status).toBe(200);
  });

  it('five wrong current passwords lock the form', async () => {
    const c = await session(t, 'guess@example.com');
    await req(t, c, 'PUT', AUTH_ROUTES.password, { password: PW });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await req(t, c, 'PUT', AUTH_ROUTES.password, { currentPassword: `wrong guess ${i}`, password: 'whatever long pw' })).status);
    }
    expect(statuses).toEqual([403, 403, 403, 403, 429]);
    const locked = await req(t, c, 'PUT', AUTH_ROUTES.password, { currentPassword: PW, password: 'whatever long pw' });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('locked');
  });
});
