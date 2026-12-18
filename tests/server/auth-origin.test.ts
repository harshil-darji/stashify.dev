// OWNER: Slice A (auth server). The origin guard in front of the sign-in and account routes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';
import { AUTH_ROUTES } from '../../shared/auth';

const PW = 'correct horse battery';

describe('origin guard on auth routes', () => {
  let t: TestServer;
  let cookie: string;
  beforeAll(async () => {
    t = await startTestServer({ NODE_ENV: 'production', SESSION_SECRET: 'test-secret', PUBLIC_URL: 'https://notes.example.com' });
    const r = await fetch(t.url + AUTH_ROUTES.setup, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: PW }),
    });
    expect(r.status).toBe(201);
    cookie = r.headers.getSetCookie()[0].split(';')[0];
  });
  afterAll(() => t.close());

  const send = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
    fetch(t.url + path, { method, headers: { 'content-type': 'application/json', cookie, ...headers }, body: JSON.stringify(body) });

  it('refuses sign-in, setup, sign-up and account changes from another site', async () => {
    const evil = { origin: 'https://evil.example' };
    const cases: [string, string, unknown][] = [
      ['POST', AUTH_ROUTES.passwordSignIn, { email: 'owner@example.com', password: PW }],
      ['POST', AUTH_ROUTES.setup, { email: 'x@example.com', password: PW }],
      ['POST', AUTH_ROUTES.passwordSignUp, { email: 'x@example.com', password: PW }],
      ['POST', AUTH_ROUTES.pairRedeem, { code: '12345678' }],
      ['POST', AUTH_ROUTES.pairingCode, {}],
      ['PUT', AUTH_ROUTES.password, { currentPassword: PW, password: 'something else long' }],
      ['POST', AUTH_ROUTES.revokeOthers, {}],
      ['PUT', AUTH_ROUTES.googleClient, { clientId: 'c', clientSecret: 's' }],
      ['POST', AUTH_ROUTES.invites, {}],
    ];
    for (const [method, path, body] of cases) {
      const r = await send(method, path, body, evil);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect((await r.json()).error).toBe('bad_origin');
    }
    // Nothing happened.
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM invites').get() as { n: number }).n).toBe(0);
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM pairing_codes').get() as { n: number }).n).toBe(0);
  });

  it('passes the same origin', async () => {
    const r = await send('POST', AUTH_ROUTES.passwordSignIn, { email: 'owner@example.com', password: PW }, { origin: 'https://notes.example.com' });
    expect(r.status).toBe(200);
    // Signing in replaced the session the request carried (no fixation): use the new one.
    cookie = r.headers.getSetCookie()[0].split(';')[0];
    const inv = await send('POST', AUTH_ROUTES.invites, {}, { origin: 'https://notes.example.com', 'sec-fetch-site': 'same-origin' });
    expect(inv.status).toBe(201);
  });
});
