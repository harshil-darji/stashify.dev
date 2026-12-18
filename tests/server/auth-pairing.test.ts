// OWNER: Slice A (auth server). Pairing codes: create on a signed-in device, redeem on another.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { SESSION_COOKIE } from '../../shared/brand';
import { AUTH_ROUTES, PAIRING_CODE_TTL_MS } from '../../shared/auth';
import { normalizePairingCode } from '../../server/auth/pairing';

async function redeem(t: TestServer, code: unknown) {
  const res = await fetch(t.url + AUTH_ROUTES.pairRedeem, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const set = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return { status: res.status, body: (await res.json()) as any, cookie: set ? set.split(';')[0] : null };
}

describe('normalizePairingCode', () => {
  it('takes 8 digits, ignoring spaces and dashes', () => {
    expect(normalizePairingCode('1234 5678')).toBe('12345678');
    expect(normalizePairingCode('1234-5678')).toBe('12345678');
    expect(normalizePairingCode('00000001')).toBe('00000001');
    for (const bad of ['1234567', '123456789', 'abcdefgh', '', null, 12345678, '1'.repeat(50)]) {
      expect(normalizePairingCode(bad)).toBeNull();
    }
  });
});

describe('pairing codes', () => {
  let t: TestServer;
  let alice: TestClient;
  beforeAll(async () => {
    t = await startTestServer();
    alice = await t.login('alice@example.com');
  });
  afterAll(() => t.close());

  it('needs a session to create a code', async () => {
    expect((await t.anon.post(AUTH_ROUTES.pairingCode)).status).toBe(401);
  });

  it('a code signs another client in as the same person, once', async () => {
    const c = await alice.post(AUTH_ROUTES.pairingCode);
    expect(c.status).toBe(200);
    expect(c.body.code).toMatch(/^\d{8}$/);
    expect(c.body.expiresAt - Date.now()).toBeGreaterThan(PAIRING_CODE_TTL_MS - 60_000);
    // Only an HMAC is stored.
    const stored = t.ctx.db.prepare('SELECT code_hash FROM pairing_codes WHERE user_id = ?').all(alice.userId) as { code_hash: string }[];
    expect(JSON.stringify(stored)).not.toContain(c.body.code);

    const r = await redeem(t, `${c.body.code.slice(0, 4)} ${c.body.code.slice(4)}`);
    expect(r.status).toBe(200);
    expect(r.body.user.id).toBe(alice.userId);
    expect(r.cookie).toBeTruthy();
    expect(r.cookie).not.toBe(alice.cookie);
    const me = await fetch(`${t.url}/api/auth/me`, { headers: { cookie: r.cookie! } }).then((x) => x.json());
    expect(me.user.id).toBe(alice.userId);
    const s = t.ctx.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND method = 'pairing'").get(alice.userId) as { n: number };
    expect(s.n).toBe(1);

    const again = await redeem(t, c.body.code);
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('bad_code');
    expect(again.cookie).toBeNull();
  });

  it('an expired code fails', async () => {
    const c = await alice.post(AUTH_ROUTES.pairingCode);
    const real = t.ctx.now;
    t.ctx.now = () => real() + PAIRING_CODE_TTL_MS + 1000;
    try {
      expect((await redeem(t, c.body.code)).body.error).toBe('bad_code');
    } finally { t.ctx.now = real; }
  });

  it('keeps at most three live codes per person', async () => {
    const codes: string[] = [];
    for (let i = 0; i < 4; i++) codes.push((await alice.post(AUTH_ROUTES.pairingCode)).body.code);
    const live = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM pairing_codes WHERE user_id = ? AND used_at IS NULL').get(alice.userId) as { n: number };
    expect(live.n).toBe(3);
    expect((await redeem(t, codes[0])).status).toBe(400);
    expect((await redeem(t, codes[3])).status).toBe(200);
  });
});

describe('pairing redemption limits', () => {
  it('limits one IP to 10 tries in 10 minutes', async () => {
    const t = await startTestServer();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await redeem(t, String(10_000_000 + i))).status);
      expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
      expect(statuses[10]).toBe(429);
    } finally { await t.close(); }
  });

  it('a junk body is a calm 400', async () => {
    const t = await startTestServer();
    try {
      for (const code of [null, 42, 'abc', '1'.repeat(500)]) expect((await redeem(t, code)).status).toBe(400);
    } finally { await t.close(); }
  });
});
