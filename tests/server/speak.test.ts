// OWNER: S18 voice. /api/speak against the mock provider and a fake OpenAI-compatible server.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestServer, type TestServer } from '../helpers/server';
import { MAX_SPEAK_CHARS, SILENT_MP3, clampSpeed, pickVoice } from '../../server/voice/tts';
import { newId } from '../../server/lib/ids';

interface FakeCall { path: string; auth: string | null; body: any }

/** A tiny OpenAI-compatible /audio/speech server. */
async function startFakeTts(): Promise<{ url: string; calls: FakeCall[]; mode: { status: number; delayMs: number }; close: () => Promise<void> }> {
  const calls: FakeCall[] = [];
  const mode = { status: 200, delayMs: 0 };
  const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => { s += c; });
    req.on('end', () => resolve(s));
  });
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    let body: unknown = raw;
    try { body = JSON.parse(raw); } catch { /* keep raw */ }
    calls.push({ path: req.url ?? '', auth: (req.headers.authorization as string | undefined) ?? null, body });
    if (mode.delayMs) await new Promise((r) => setTimeout(r, mode.delayMs));
    if (!req.url?.endsWith('/audio/speech')) { res.writeHead(404).end(); return; }
    if (mode.status !== 200) {
      res.writeHead(mode.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'secret upstream detail' } }));
      return;
    }
    const input = String((body as { input?: string }).input ?? '');
    res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from(`ID3-fake-audio:${input}`));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return { url, calls, mode, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function countedUsage(t: TestServer, userId: string): number {
  const row = t.ctx.db.prepare('SELECT COALESCE(SUM(counted),0) AS n FROM usage_events WHERE user_id = ?').get(userId) as { n: number };
  return Number(row.n);
}

describe('tts helpers', () => {
  it('clamps speed into the prefs range', () => {
    expect(clampSpeed(undefined)).toBe(1);
    expect(clampSpeed(Number.NaN)).toBe(1);
    expect(clampSpeed(0.1)).toBe(0.75);
    expect(clampSpeed(3)).toBe(1.5);
    expect(clampSpeed(1.2)).toBe(1.2);
  });

  it('silent mp3 is a run of valid MPEG-1 Layer III frame headers', () => {
    expect(SILENT_MP3.length).toBe(104 * 8);
    for (let i = 0; i < 8; i++) expect([...SILENT_MP3.subarray(i * 104, i * 104 + 4)]).toEqual([0xff, 0xfb, 0x10, 0xc0]);
  });
});

describe('/api/speak with the mock provider', () => {
  let t: TestServer;
  beforeAll(async () => { t = await startTestServer({ TTS_MODEL: 'tts-mock', TTS_VOICES: 'alloy,verse', AI_MONTHLY_LIMIT: '3' }); });
  afterAll(async () => { await t.close(); });

  it('needs a session', async () => {
    expect((await t.anon.get('/api/speak')).status).toBe(401);
    expect((await t.anon.post('/api/speak', { text: 'hi' })).status).toBe(401);
  });

  it('reports availability and voices', async () => {
    const a = await t.login('speak-status@example.com');
    const res = await a.get('/api/speak');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ available: true, voices: ['alloy', 'verse'] });
    expect(pickVoice(t.ctx, 'nope', 'verse')).toBe('verse');
    expect(pickVoice(t.ctx, 'nope', null)).toBe('alloy');
  });

  it('returns audio and does not count it as an AI response', async () => {
    const a = await t.login('speak-audio@example.com');
    const res = await a.fetch('/api/speak', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'What would change if this were false?', speed: 1.25 }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^audio\//);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(0);
    expect(countedUsage(t, a.userId)).toBe(0);
  });

  it('rejects empty, non-string and over-long text with 400', async () => {
    const a = await t.login('speak-400@example.com');
    expect((await a.post('/api/speak', { text: '   ' })).status).toBe(400);
    expect((await a.post('/api/speak', { text: 42 })).status).toBe(400);
    expect((await a.post('/api/speak', {})).status).toBe(400);
    expect((await a.post('/api/speak', { text: 'x'.repeat(MAX_SPEAK_CHARS + 1) })).status).toBe(400);
    const ok = await a.fetch('/api/speak', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x'.repeat(MAX_SPEAK_CHARS) }),
    });
    expect(ok.status).toBe(200);
  });

  it('applies the monthly limit (429 with usage)', async () => {
    const a = await t.login('speak-limit@example.com');
    const ins = t.ctx.db.prepare('INSERT INTO usage_events (id, user_id, task, counted, web, input_tokens, output_tokens, created_at) VALUES (?, ?, ?, 1, 0, 0, 0, ?)');
    for (let i = 0; i < 3; i++) ins.run(newId(), a.userId, 'read', t.ctx.now());
    const res = await a.post('/api/speak', { text: 'Hello there.' });
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('limit');
    expect(res.body.usage.remaining).toBe(0);
  });

  it('rate limits bursts per user', async () => {
    const a = await t.login('speak-burst@example.com');
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await a.post('/api/speak', { text: 'Hi.' })).status;
    expect(last).toBe(429);
    // Another user is not affected.
    const b = await t.login('speak-burst-other@example.com');
    expect((await b.fetch('/api/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"Hi."}' })).status).toBe(200);
  });
});

describe('/api/speak when server speech is off', () => {
  it('is unavailable without TTS_MODEL (503 on POST)', async () => {
    const t = await startTestServer();
    try {
      const a = await t.login('speak-off@example.com');
      expect((await a.get('/api/speak')).body).toEqual({ available: false, voices: [] });
      const res = await a.post('/api/speak', { text: 'Hello.' });
      expect(res.status).toBe(503);
      expect(res.body.error).toBe('tts_unavailable');
    } finally { await t.close(); }
  });

  it('is unavailable when AI is switched off', async () => {
    const t = await startTestServer({ TTS_MODEL: 'tts-mock', AI_DISABLED: '1' });
    try {
      const a = await t.login('speak-killed@example.com');
      expect((await a.get('/api/speak')).body.available).toBe(false);
      expect((await a.post('/api/speak', { text: 'Hello.' })).status).toBe(503);
    } finally { await t.close(); }
  });

  it('is unavailable when no provider is configured', async () => {
    const t = await startTestServer({ TTS_MODEL: 'tts-1', AI_PROVIDER: 'none' });
    try {
      const a = await t.login('speak-none@example.com');
      expect((await a.get('/api/speak')).body.available).toBe(false);
    } finally { await t.close(); }
  });
});

describe('/api/speak against a fake OpenAI-compatible server', () => {
  let fake: Awaited<ReturnType<typeof startFakeTts>>;
  let t: TestServer;
  beforeAll(async () => {
    fake = await startFakeTts();
    t = await startTestServer({
      AI_PROVIDER: 'openai',
      OPENAI_BASE_URL: fake.url,
      OPENAI_API_KEY: 'sk-server-key',
      TTS_MODEL: 'tts-1',
      TTS_VOICES: 'alloy,verse',
      AI_TIMEOUT_MS: '500',
    });
  });
  afterAll(async () => { await t.close(); await fake.close(); });
  afterEach(() => { fake.calls.length = 0; fake.mode.status = 200; fake.mode.delayMs = 0; });

  const speak = (a: Awaited<ReturnType<TestServer['login']>>, body: unknown) =>
    a.fetch('/api/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('reports available with the configured voices', async () => {
    const a = await t.login('fake-status@example.com');
    expect((await a.get('/api/speak')).body).toEqual({ available: true, voices: ['alloy', 'verse'] });
  });

  it('streams back the upstream audio and sends model, voice and clamped speed', async () => {
    const a = await t.login('fake-audio@example.com');
    const res = await speak(a, { text: '  Is that really visible from orbit?  ', voice: 'verse', speed: 3 });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('ID3-fake-audio:Is that really visible from orbit?');
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    expect(call.path).toBe('/v1/audio/speech');
    expect(call.auth).toBe('Bearer sk-server-key');
    expect(call.body).toMatchObject({ model: 'tts-1', input: 'Is that really visible from orbit?', voice: 'verse', speed: 1.5 });
  });

  it('falls back to the preferred, then the first voice', async () => {
    const a = await t.login('fake-voice@example.com');
    await speak(a, { text: 'One.', voice: 'Samantha' });
    expect(fake.calls[0].body.voice).toBe('alloy');
    expect((await a.patch('/api/settings', { prefs: { voiceName: 'verse' } })).status).toBe(200);
    await speak(a, { text: 'Two.' });
    expect(fake.calls[1].body.voice).toBe('verse');
  });

  it("uses the user's own key when they saved one", async () => {
    const a = await t.login('fake-ownkey@example.com');
    t.ctx.db.prepare('UPDATE users SET openai_key = ? WHERE id = ?').run('sk-user-own-key', a.userId);
    const res = await speak(a, { text: 'Mine.' });
    expect(res.status).toBe(200);
    expect(fake.calls[0].auth).toBe('Bearer sk-user-own-key');
  });

  it('maps upstream errors to 502 without leaking details', async () => {
    const a = await t.login('fake-err@example.com');
    fake.mode.status = 500;
    const res = await speak(a, { text: 'Hello.' });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe('model_error');
    expect(JSON.stringify(body)).not.toContain('secret upstream detail');
    expect(JSON.stringify(body)).not.toContain('sk-server-key');
  });

  it('times out slow upstreams with 502', async () => {
    const a = await t.login('fake-slow@example.com');
    fake.mode.delayMs = 1500;
    const res = await speak(a, { text: 'Slow.' });
    expect(res.status).toBe(502);
  });
});
