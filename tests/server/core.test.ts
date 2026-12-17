// OWNER: S01 server-core.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';

let t: TestServer;
beforeAll(async () => { t = await startTestServer(); });
afterAll(async () => { await t.close(); });

describe('server core', () => {
  it('serves health', async () => {
    const r = await t.anon.get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
  });

  it('requires a session for private routes', async () => {
    const r = await t.anon.get('/api/notes');
    expect(r.status).toBe(401);
  });

  it('dev-login creates a session that /api/auth/me sees', async () => {
    const alice = await t.login('alice@example.com', 'Alice');
    const me = await alice.get('/api/auth/me');
    expect(me.body.user.email).toBe('alice@example.com');
  });

  it('unknown api routes are JSON 404s', async () => {
    const alice = await t.login('alice@example.com');
    const r = await alice.get('/api/definitely-not-a-route');
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('not_found');
  });
});
