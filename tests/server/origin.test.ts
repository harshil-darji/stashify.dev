import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { isAllowedOrigin } from '../../server/lib/origin';
import { ROUTES } from '../../shared/api';

describe('isAllowedOrigin', () => {
  const prod = { env: 'production' as const, publicUrl: 'https://notes.example.com', allowedOrigins: ['https://app.example.org'] };
  const dev = { env: 'development' as const, publicUrl: 'http://localhost:5173' };

  it('allows the public origin and ALLOWED_ORIGINS', () => {
    expect(isAllowedOrigin(prod, 'https://notes.example.com')).toBe(true);
    expect(isAllowedOrigin(prod, 'https://app.example.org')).toBe(true);
    expect(isAllowedOrigin(prod, 'https://evil.example')).toBe(false);
    expect(isAllowedOrigin(prod, 'http://notes.example.com')).toBe(false);
    expect(isAllowedOrigin(prod, 'null')).toBe(false);
  });

  it('allows loopback origins only outside production', () => {
    expect(isAllowedOrigin(prod, 'http://localhost:3000')).toBe(false);
    expect(isAllowedOrigin(prod, 'http://127.0.0.1:8787')).toBe(false);
    expect(isAllowedOrigin(dev, 'http://localhost:3000')).toBe(true);
    expect(isAllowedOrigin(dev, 'http://127.0.0.1:8787')).toBe(true);
    expect(isAllowedOrigin(dev, 'http://[::1]:8787')).toBe(true);
    expect(isAllowedOrigin(dev, 'https://evil.example')).toBe(false);
  });
});

describe('origin guard', () => {
  let srv: TestServer;
  let alice: TestClient;
  beforeAll(async () => {
    srv = await startTestServer({ ALLOWED_ORIGINS: 'https://partner.example' });
    alice = await srv.login('origin@example.com');
  });
  afterAll(() => srv.close());

  let n = 0;
  const post = (headers: Record<string, string>) =>
    alice.fetch(ROUTES.folders, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ name: `From somewhere ${++n}` }),
    });

  it('rejects a state-changing request from another origin', async () => {
    const res = await post({ origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'bad_origin' });
  });

  it('rejects Sec-Fetch-Site: cross-site', async () => {
    const res = await post({ 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
  });

  it('passes the same origin, ALLOWED_ORIGINS, and requests without Origin', async () => {
    expect((await post({ origin: new URL(srv.config.publicUrl).origin })).status).toBe(201);
    expect((await post({ origin: 'https://partner.example' })).status).toBe(201);
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(201);
    expect((await post({})).status).toBe(201);
  });

  it('leaves reads alone', async () => {
    const res = await alice.fetch(ROUTES.folders, { headers: { origin: 'https://evil.example' } });
    expect(res.status).toBe(200);
  });
});
