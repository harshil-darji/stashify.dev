// OWNER: S04 ai-provider. Monthly usage counter: silence and failures are not counted,
// the limit raises 429 `limit` with `usage`, and users and months are counted separately.
import { describe, it, expect, afterEach } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';
import { usageInfo, assertUnderLimit, recordUsage } from '../../server/ai/usage';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpError, h, errorMiddleware } from '../../server/lib/http';

let t: TestServer | null = null;
afterEach(async () => { if (t) await t.close(); t = null; });

describe('usage', () => {
  it('counts only counted events; silence and failures are free', async () => {
    t = await startTestServer({ AI_MONTHLY_LIMIT: '3' });
    const a = await t.login('a@example.com');
    expect(usageInfo(t.ctx, a.userId)).toMatchObject({ used: 0, limit: 3, remaining: 3 });
    recordUsage(t.ctx, a.userId, { task: 'read', counted: false, inputTokens: 100 }); // silence
    recordUsage(t.ctx, a.userId, { task: 'draw', counted: false }); // failure
    expect(usageInfo(t.ctx, a.userId).used).toBe(0);
    recordUsage(t.ctx, a.userId, { task: 'ask', counted: true, web: true, inputTokens: 10, outputTokens: 5 });
    expect(usageInfo(t.ctx, a.userId)).toMatchObject({ used: 1, remaining: 2 });
    const row = t.ctx.db.prepare('SELECT task, counted, web, input_tokens, output_tokens FROM usage_events WHERE user_id = ? AND counted = 1').get(a.userId) as Record<string, unknown>;
    expect(row).toMatchObject({ task: 'ask', counted: 1, web: 1, input_tokens: 10, output_tokens: 5 });
  });

  it('assertUnderLimit throws 429 limit with usage once the limit is reached', async () => {
    t = await startTestServer({ AI_MONTHLY_LIMIT: '2' });
    const a = await t.login('a@example.com');
    const b = await t.login('b@example.com');
    expect(assertUnderLimit(t.ctx, a.userId).remaining).toBe(2);
    recordUsage(t.ctx, a.userId, { task: 'ask', counted: true });
    recordUsage(t.ctx, a.userId, { task: 'reply', counted: true });
    let err: unknown;
    try { assertUnderLimit(t.ctx, a.userId); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(HttpError);
    const he = err as HttpError;
    expect(he.status).toBe(429);
    expect(he.code).toBe('limit');
    expect(he.message).toMatch(/writing still saves/i);
    expect(he.extra?.usage).toMatchObject({ used: 2, limit: 2, remaining: 0 });
    // Other users are unaffected.
    expect(assertUnderLimit(t.ctx, b.userId).used).toBe(0);
  });

  it('no limit configured means never limited', async () => {
    t = await startTestServer();
    const a = await t.login('a@example.com');
    for (let i = 0; i < 5; i++) recordUsage(t.ctx, a.userId, { task: 'ask', counted: true });
    expect(assertUnderLimit(t.ctx, a.userId)).toMatchObject({ used: 5, limit: null, remaining: null });
  });

  it('resets at the start of each UTC month', async () => {
    t = await startTestServer({ AI_MONTHLY_LIMIT: '1' });
    const a = await t.login('a@example.com');
    let now = Date.UTC(2026, 10, 30, 23, 0);
    const ctx = { ...t.ctx, now: () => now };
    recordUsage(ctx, a.userId, { task: 'ask', counted: true });
    expect(() => assertUnderLimit(ctx, a.userId)).toThrow(HttpError);
    now = Date.UTC(2026, 11, 1, 0, 5);
    expect(assertUnderLimit(ctx, a.userId)).toMatchObject({ used: 0, remaining: 1, periodStart: Date.UTC(2026, 11, 1) });
  });

  it('serialises as a 429 JSON body with usage through the error middleware', async () => {
    t = await startTestServer({ AI_MONTHLY_LIMIT: '1' });
    const a = await t.login('a@example.com');
    recordUsage(t.ctx, a.userId, { task: 'ask', counted: true });
    const ctx = t.ctx;
    const app = express();
    app.post('/x', h(() => { assertUnderLimit(ctx, a.userId); }));
    app.use(errorMiddleware);
    const srv = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/x`, { method: 'POST' });
      expect(res.status).toBe(429);
      expect(await res.json()).toMatchObject({ error: 'limit', usage: { used: 1, limit: 1, remaining: 0 } });
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
