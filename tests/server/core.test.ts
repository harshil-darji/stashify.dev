// OWNER: S01 server-core.
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import express from 'express';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { z } from 'zod';
import { startTestServer, type TestServer } from '../helpers/server';
import { readSse } from '../helpers/sse';
import { loadConfig, configWarnings, ConfigError } from '../../server/config';
import { createApp } from '../../server/app';
import { APP_CSP, API_CSP, HttpError, errorMiddleware, h, parseWith, csrfGuard } from '../../server/lib/http';
import { rateLimit } from '../../server/lib/rateLimit';
import { openSse, formatSseEvent, parseSseEvents } from '../../server/lib/sse';
import { newId, randomToken, sha256, isValidId } from '../../server/lib/ids';

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

async function listen(app: express.Express): Promise<{ url: string; server: Server; close: () => Promise<void> }> {
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    server,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

let t: TestServer;
beforeAll(async () => { t = await startTestServer(); });
afterAll(async () => { await t.close(); });

describe('server core', () => {
  it('serves health, uncached', async () => {
    const res = await t.anon.fetch('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('cache-control')).toBe('no-store');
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

  it('sends security headers, and a no-script CSP on the API', async () => {
    const res = await t.anon.fetch('/api/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
    expect(res.headers.get('content-security-policy')).toBe(API_CSP);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('strict-transport-security')).toBeNull(); // PUBLIC_URL is http here
  });

  it('answers bad JSON with 400 and oversized JSON with 413', async () => {
    const alice = await t.login('alice@example.com');
    const bad = await alice.fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('bad_request');
    const huge = await alice.fetch('/api/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x'.repeat(9 * 1024 * 1024) }),
    });
    expect(huge.status).toBe(413);
    expect((await huge.json()).error).toBe('too_large');
  });
});

describe('CSRF guard', () => {
  const post = (client: TestServer['anon'], path: string, type: string | null, body: BodyInit | null, method = 'POST') =>
    client.fetch(path, { method, headers: type ? { 'content-type': type } : {}, body });

  it('rejects a non-JSON POST to /api/notes with 415, signed in or not', async () => {
    const alice = await t.login('alice@example.com');
    for (const c of [t.anon, alice]) {
      for (const [type, body] of [
        ['text/plain', '{"title":"x"}'],
        ['application/x-www-form-urlencoded', 'title=x'],
        ['multipart/form-data; boundary=zz', '--zz--'],
      ] as const) {
        const res = await post(c, '/api/notes', type, body);
        expect(res.status, type).toBe(415);
        expect((await res.json()).error).toBe('unsupported_media_type');
      }
      const none = await c.fetch('/api/notes', { method: 'POST' });
      expect(none.status).toBe(415);
    }
    const notes = await alice.get('/api/notes');
    expect(notes.status).toBe(200);
    expect(notes.body.notes ?? []).toHaveLength(0); // nothing was created
  });

  it('rejects non-JSON PUT, PATCH and DELETE bodies', async () => {
    const alice = await t.login('alice@example.com');
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await post(alice, '/api/settings', 'text/plain', 'x', method);
      expect(res.status, method).toBe(415);
    }
  });

  it('lets JSON through, with or without a charset', async () => {
    const res = await t.anon.fetch('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      body: JSON.stringify({ email: 'carol@example.com' }),
    });
    expect(res.status).toBe(200);
  });

  it('lets a bodiless DELETE through (and the route decides)', async () => {
    const alice = await t.login('alice@example.com');
    const res = await alice.fetch('/api/memory/does-not-exist', { method: 'DELETE' });
    expect(res.status).not.toBe(415);
    expect(res.status).toBe(404);
  });

  it('allows image/* uploads to /api/assets, and only there', async () => {
    const alice = await t.login('alice@example.com');
    const ok = await alice.fetch('/api/assets', { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG_1x1 });
    expect(ok.status).not.toBe(415);
    const octet = await alice.fetch('/api/assets', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: PNG_1x1 });
    expect(octet.status).toBe(415);
    const elsewhere = await alice.fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG_1x1 });
    expect(elsewhere.status).toBe(415);
  });

  it('never blocks reads', async () => {
    const res = await t.anon.fetch('/api/health', { headers: { 'content-type': 'text/plain' } });
    expect(res.status).toBe(200);
  });

  it('works as plain middleware', async () => {
    const app = express();
    app.use('/api', csrfGuard());
    app.post('/api/assets', (_req, res) => { res.json({ ok: true }); });
    app.delete('/api/x', (_req, res) => { res.json({ ok: true }); });
    const s = await listen(app);
    try {
      expect((await fetch(`${s.url}/api/assets`, { method: 'POST', headers: { 'content-type': 'image/webp' }, body: 'RIFF' })).status).toBe(200);
      expect((await fetch(`${s.url}/api/assets?noteId=abc`, { method: 'POST', headers: { 'content-type': 'image/gif' }, body: 'GIF8' })).status).toBe(200);
      expect((await fetch(`${s.url}/api/x`, { method: 'DELETE' })).status).toBe(200);
      expect((await fetch(`${s.url}/api/x`, { method: 'DELETE', headers: { 'content-type': 'text/plain' }, body: 'x' })).status).toBe(415);
    } finally {
      await s.close();
    }
  });
});

describe('errors', () => {
  it('maps HttpError (with extra fields), parse helpers and unknown errors', async () => {
    const app = express();
    app.use(express.json());
    app.get('/http', h(async () => { throw new HttpError(429, 'limit', 'Monthly limit reached.', { usage: { used: 3, limit: 3 } }); }));
    app.post('/parse', h((req, res) => {
      const body = parseWith(z.object({ title: z.string().max(3) }), req.body);
      res.json(body);
    }));
    app.get('/boom', h(async () => { throw new Error('secret internals'); }));
    app.use(errorMiddleware);
    const s = await listen(app);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const a = await fetch(`${s.url}/http`);
      expect(a.status).toBe(429);
      expect(await a.json()).toEqual({ error: 'limit', message: 'Monthly limit reached.', usage: { used: 3, limit: 3 } });
      const p = await fetch(`${s.url}/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"long"}' });
      expect(p.status).toBe(400);
      expect((await p.json()).message).toMatch(/^title: /);
      const ok = await fetch(`${s.url}/parse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"ok"}' });
      expect(await ok.json()).toEqual({ title: 'ok' });
      const b = await fetch(`${s.url}/boom`);
      expect(b.status).toBe(500);
      const body = await b.json();
      expect(body.error).toBe('server_error');
      expect(JSON.stringify(body)).not.toContain('secret internals');
    } finally {
      spy.mockRestore();
      await s.close();
    }
  });
});

describe('rateLimit', () => {
  function harness(opts: Parameters<typeof rateLimit>[0]) {
    const limiter = rateLimit(opts);
    const calls: { status: number; headers: Record<string, string>; body?: unknown }[] = [];
    const run = (req: Partial<express.Request>) => {
      const headers: Record<string, string> = {};
      let status = 200;
      let body: unknown;
      const res = {
        setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
        status: (s: number) => { status = s; return res; },
        json: (b: unknown) => { body = b; return res; },
      } as unknown as express.Response;
      let passed = false;
      limiter(req as express.Request, res, () => { passed = true; });
      calls.push({ status, headers, body });
      return { passed, status, headers, body };
    };
    return { limiter, run, calls };
  }

  it('allows max hits per window per key, then 429 with Retry-After until the window resets', () => {
    let now = 1_000_000;
    const { run, limiter } = harness({ windowMs: 60_000, max: 2, now: () => now });
    const ip = { ip: '10.0.0.1' } as Partial<express.Request>;
    expect(run(ip).passed).toBe(true);
    const second = run(ip);
    expect(second.passed).toBe(true);
    expect(second.headers['ratelimit-remaining']).toBe('0');
    const third = run(ip);
    expect(third.passed).toBe(false);
    expect(third.status).toBe(429);
    expect((third.body as { error: string }).error).toBe('rate_limited');
    expect(third.headers['retry-after']).toBe('60');
    expect(run({ ip: '10.0.0.2' }).passed).toBe(true); // other IPs unaffected
    now += 30_000;
    expect(run(ip).headers['retry-after']).toBe('30');
    now += 30_001;
    expect(run(ip).passed).toBe(true);
    expect(limiter.remaining('10.0.0.1')).toBe(1);
    limiter.reset();
    expect(limiter.remaining('10.0.0.1')).toBe(2);
  });

  it('uses a custom key (case-insensitive), skips empty keys and uses a custom message', () => {
    const { run } = harness({ windowMs: 1000, max: 1, key: (r) => (r.body as { email?: string }).email, message: 'Slow down.' });
    expect(run({ body: { email: 'A@x.com' } }).passed).toBe(true);
    const blocked = run({ body: { email: 'a@X.com' } });
    expect(blocked.passed).toBe(false);
    expect((blocked.body as { message: string }).message).toBe('Slow down.');
    expect(run({ body: {} }).passed).toBe(true);
    expect(run({ body: {} }).passed).toBe(true);
  });

  it('max 0 always blocks; bad options throw', () => {
    const { run } = harness({ windowMs: 1000, max: 0 });
    expect(run({ ip: '1.1.1.1' }).status).toBe(429);
    expect(() => rateLimit({ windowMs: 0, max: 1 })).toThrow();
  });

  it('works mounted in an app (uses req.ip)', async () => {
    const app = express();
    app.get('/x', rateLimit({ windowMs: 60_000, max: 1 }), (_req, res) => { res.json({ ok: true }); });
    const s = await listen(app);
    try {
      expect((await fetch(`${s.url}/x`)).status).toBe(200);
      const r = await fetch(`${s.url}/x`);
      expect(r.status).toBe(429);
      expect(r.headers.get('retry-after')).toBeTruthy();
    } finally {
      await s.close();
    }
  });
});

describe('SSE', () => {
  it('streams events in order, pings, and closes', async () => {
    const app = express();
    app.get('/s', (_req, res) => {
      const sse = openSse(res, { pingMs: 20 });
      sse.send({ type: 'start', requestId: 'r1' } as never);
      setTimeout(() => {
        sse.send({ type: 'delta', text: 'Hello\nworld "quoted"' } as never);
        sse.send({ type: 'done' } as never);
        sse.close();
        sse.close(); // idempotent
        sse.send({ type: 'delta', text: 'after close' } as never); // ignored
      }, 60);
    });
    const s = await listen(app);
    try {
      const res = await fetch(`${s.url}/s`);
      expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
      expect(res.headers.get('cache-control')).toContain('no-cache');
      const text = await res.text();
      expect(text).toContain(': ping');
      expect(text).toContain('event: delta\n');
      const events = parseSseEvents<{ type: string; text?: string }>(text);
      expect(events.map((e) => e.type)).toEqual(['start', 'delta', 'done']);
      expect(events[1].text).toBe('Hello\nworld "quoted"');
    } finally {
      await s.close();
    }
  });

  it('aborts the signal when the client disconnects', async () => {
    let resolveAborted!: (v: { closed: boolean }) => void;
    const aborted = new Promise<{ closed: boolean }>((r) => { resolveAborted = r; });
    const app = express();
    app.get('/s', (_req, res) => {
      const sse = openSse(res);
      sse.send({ type: 'start' } as never);
      sse.signal.addEventListener('abort', () => resolveAborted({ closed: sse.closed }));
    });
    const s = await listen(app);
    try {
      const ac = new AbortController();
      const res = await fetch(`${s.url}/s`, { signal: ac.signal });
      const reader = res.body!.getReader();
      await reader.read();
      ac.abort();
      await expect(aborted).resolves.toEqual({ closed: true });
    } finally {
      await s.close();
    }
  });

  it('formats and parses the wire format', () => {
    const wire = formatSseEvent({ type: 'delta', text: 'a' } as { type: string }) + ': ping\n\n' + formatSseEvent({ type: 'done' });
    expect(parseSseEvents(wire)).toEqual([{ type: 'delta', text: 'a' }, { type: 'done' }]);
  });

  it('readSse helper reads a whole response', async () => {
    const res = new Response(formatSseEvent({ type: 'start' }) + formatSseEvent({ type: 'done' }));
    expect((await readSse(res)).map((e) => e.type)).toEqual(['start', 'done']);
  });
});

describe('config', () => {
  it('has sensible development defaults', () => {
    const c = loadConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    expect(c.env).toBe('development');
    expect(c.port).toBe(8787);
    expect(c.host).toBe('127.0.0.1');
    expect(c.publicUrl).toBe('http://localhost:5173');
    expect(c.devLogin).toBe(true);
    expect(c.exposeMagicLink).toBe(true);
    expect(c.ai.provider).toBe('none');
    expect(c.google).toBeNull();
    expect(c.trustProxy).toBe('loopback');
    expect(c.webDist).toMatch(/web[\\/]dist$/);
  });

  it('treats empty values (KEY= in .env) as unset and trims slashes', () => {
    const c = loadConfig({
      NODE_ENV: 'development', PORT: '', AI_MONTHLY_LIMIT: '', OPENAI_MODEL: '', SEARCH_PROVIDER: '',
      OPENAI_BASE_URL: 'http://localhost:11434/v1/', PUBLIC_URL: 'https://notes.example.com/',
    } as NodeJS.ProcessEnv);
    expect(c.port).toBe(8787);
    expect(c.ai.monthlyLimit).toBeNull();
    expect(c.ai.model).toBe('gpt-4o-mini');
    expect(c.search.provider).toBe('auto');
    expect(c.ai.provider).toBe('openai'); // inferred from OPENAI_BASE_URL
    expect(c.ai.baseUrl).toBe('http://localhost:11434/v1');
    expect(c.publicUrl).toBe('https://notes.example.com');
  });

  it('parses numbers, flags and the proxy setting', () => {
    const c = loadConfig({
      NODE_ENV: 'development', AI_MONTHLY_LIMIT: '50', OPENAI_VISION: '0', AI_DISABLED: 'true',
      TRUST_PROXY: '1', HOST: '0.0.0.0', TTS_VOICES: ' a, b ,,c ',
    } as NodeJS.ProcessEnv);
    expect(c.ai.monthlyLimit).toBe(50);
    expect(c.ai.vision).toBe(false);
    expect(c.ai.disabled).toBe(true);
    expect(c.trustProxy).toBe(1);
    expect(c.host).toBe('0.0.0.0');
    expect(c.tts.voices).toEqual(['a', 'b', 'c']);
    expect(loadConfig({ TRUST_PROXY: 'true' } as NodeJS.ProcessEnv).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: '10.0.0.0/8' } as NodeJS.ProcessEnv).trustProxy).toBe('10.0.0.0/8');
  });

  it('reads the sign-in mode, proxy trust and trusted hosts for automatic sign-in', () => {
    const none = loadConfig({} as NodeJS.ProcessEnv).signIn;
    expect(none).toEqual({ mode: null, trustProxyHeaders: false, trustedHosts: [] });
    const c = loadConfig({ SIGN_IN_MODE: 'Home', TRUST_PROXY: '1', SIGN_IN_TRUSTED_HOSTS: ' Notes.Example.org:8443, box.example.net., notes.example.org ' } as NodeJS.ProcessEnv);
    expect(c.signIn).toEqual({ mode: 'home', trustProxyHeaders: true, trustedHosts: ['notes.example.org', 'box.example.net'] });
    for (const off of ['0', 'false', 'off', 'no', '']) {
      expect(loadConfig({ TRUST_PROXY: off } as NodeJS.ProcessEnv).signIn?.trustProxyHeaders).toBe(false);
    }
    expect(loadConfig({ TRUST_PROXY: 'loopback' } as NodeJS.ProcessEnv).signIn?.trustProxyHeaders).toBe(true);
    expect(() => loadConfig({ SIGN_IN_MODE: 'sometimes' } as NodeJS.ProcessEnv)).toThrow(/SIGN_IN_MODE must be one of always, home, never/);
    expect(() => loadConfig({ SIGN_IN_TRUSTED_HOSTS: 'https://notes.example.org' } as NodeJS.ProcessEnv)).toThrow(/SIGN_IN_TRUSTED_HOSTS/);
    expect(configWarnings(loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 's', SIGN_IN_MODE: 'never' } as NodeJS.ProcessEnv)).join(' ')).toMatch(/SIGN_IN_MODE=never/);
  });

  it('rejects invalid values with a readable ConfigError', () => {
    expect(() => loadConfig({ PORT: 'eighty' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => loadConfig({ PORT: '70000' } as NodeJS.ProcessEnv)).toThrow(/PORT/);
    expect(() => loadConfig({ AI_PROVIDER: 'ollama' } as NodeJS.ProcessEnv)).toThrow(/AI_PROVIDER must be one of openai, mock, none/);
    expect(() => loadConfig({ SEARCH_PROVIDER: 'google' } as NodeJS.ProcessEnv)).toThrow(/SEARCH_PROVIDER/);
    expect(() => loadConfig({ AI_MONTHLY_LIMIT: '-3' } as NodeJS.ProcessEnv)).toThrow(/AI_MONTHLY_LIMIT/);
    expect(() => loadConfig({ PUBLIC_URL: 'notes.example.com' } as NodeJS.ProcessEnv)).toThrow(/PUBLIC_URL/);
  });

  it('enables Google only when both id and secret are set', () => {
    expect(loadConfig({ GOOGLE_CLIENT_ID: 'id' } as NodeJS.ProcessEnv).google).toBeNull();
    const g = loadConfig({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_TOKEN_URL: 'http://127.0.0.1:1/token' } as NodeJS.ProcessEnv).google;
    expect(g).toEqual({ clientId: 'id', clientSecret: 'sec', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'http://127.0.0.1:1/token' });
  });

  it('production: sign-in flags off by default, a session secret generated once and kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nb-cfg-'));
    try {
      const env = { NODE_ENV: 'production', DATA_DIR: dir } as NodeJS.ProcessEnv;
      const a = loadConfig(env);
      expect(a.devLogin).toBe(false);
      expect(a.magicLink).toBe(false);
      expect(a.exposeMagicLink).toBe(false);
      expect(a.host).toBe('0.0.0.0');
      expect(a.publicUrl).toBe('http://localhost:8787');
      expect(a.sessionSecret.length).toBeGreaterThanOrEqual(32);
      expect(existsSync(join(dir, '.session-secret'))).toBe(true);
      expect(loadConfig(env).sessionSecret).toBe(a.sessionSecret);
      expect(readFileSync(join(dir, '.session-secret'), 'utf8').trim()).toBe(a.sessionSecret);
      expect(loadConfig({ ...env, SESSION_SECRET: 'given' }).sessionSecret).toBe('given');
      expect(loadConfig({ ...env, ENABLE_DEV_LOGIN: '1', MAGIC_LINK_ENABLED: '1' }).devLogin).toBe(true);
      expect(configWarnings(a).join('\n')).toMatch(/No sign-in method/);
      const ok = loadConfig({ ...env, MAGIC_LINK_ENABLED: '1', PUBLIC_URL: 'https://n.example.com', AI_PROVIDER: 'mock' });
      expect(configWarnings(ok)).toEqual([]);
      // Extra catalog entries behave like reviewed ones, and the warning says so.
      const extra = configWarnings({ ...ok, connectors: { allowLoopback: false, extraCatalogPath: '/tmp/extra.json' } }).join('\n');
      expect(extra).toMatch(/CONNECTORS_EXTRA_CATALOG adds connector entries from \/tmp\/extra\.json, treated as reviewed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies overrides last', () => {
    expect(loadConfig({} as NodeJS.ProcessEnv, { port: 1234 }).port).toBe(1234);
  });
});

describe('ids', () => {
  it('makes ids, tokens and hashes', () => {
    expect(isValidId(newId())).toBe(true);
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(24)).toHaveLength(32);
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(isValidId('short')).toBe(false);
    expect(isValidId('has space in it')).toBe(false);
    expect(isValidId(42)).toBe(false);
  });
});

describe('production web app', () => {
  let dir: string;
  let dist: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'nb-prod-'));
    dist = join(dir, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><head><script type="module" src="/assets/app-1a2b.js"></script></head><body><div id="root"></div></body></html>');
    writeFileSync(join(dist, 'assets', 'app-1a2b.js'), 'console.log(1)');
    writeFileSync(join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  const prodConfig = (extra: Record<string, string> = {}) =>
    loadConfig({
      NODE_ENV: 'production', DATA_DIR: join(dir, 'data'), SESSION_SECRET: 's', WEB_DIST: dist,
      AI_PROVIDER: 'mock', PUBLIC_URL: 'https://notes.example.com', ...extra,
    } as NodeJS.ProcessEnv);

  it('serves web/dist with an SPA fallback and the CSP header', async () => {
    const { app, ctx } = createApp(prodConfig());
    const s = await listen(app);
    try {
      for (const path of ['/', '/n/abc-123', '/settings/profile', '/s/tok_EN', '/library?x=1']) {
        const res = await fetch(s.url + path);
        expect(res.status, path).toBe(200);
        expect(res.headers.get('content-type'), path).toMatch(/text\/html/);
        expect(await res.text()).toContain('<div id="root">');
        expect(res.headers.get('content-security-policy')).toBe(APP_CSP);
        expect(res.headers.get('cache-control')).toBe('no-cache');
        expect(res.headers.get('strict-transport-security')).toContain('max-age=');
      }
      const js = await fetch(`${s.url}/assets/app-1a2b.js`);
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toMatch(/javascript/);
      expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const icon = await fetch(`${s.url}/favicon.svg`);
      expect(icon.status).toBe(200);
      expect(icon.headers.get('cache-control')).toBe('public, max-age=3600');
      expect((await fetch(`${s.url}/assets/missing-9z.js`)).status).toBe(404);
      expect((await fetch(`${s.url}/index.html`)).headers.get('cache-control')).toBe('no-cache');
      // The API is never swallowed by the fallback.
      const health = await fetch(`${s.url}/api/health`);
      expect(await health.json()).toEqual({ ok: true });
      expect(health.headers.get('content-security-policy')).toBe(API_CSP);
      const unknown = await fetch(`${s.url}/api/nope`);
      expect(unknown.headers.get('content-type')).toMatch(/json/);
      expect(unknown.status).toBe(401);
      // Dev login is off in production unless enabled.
      const dev = await fetch(`${s.url}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"a@b.co"}' });
      expect(dev.status).toBe(404);
    } finally {
      await s.close();
      ctx.db.close();
    }
  });

  it('explains a missing build instead of failing silently', async () => {
    const { app, ctx } = createApp(prodConfig({ WEB_DIST: join(dir, 'nothing-here') }));
    const s = await listen(app);
    try {
      const res = await fetch(`${s.url}/n/1`);
      expect(res.status).toBe(503);
      expect(await res.text()).toMatch(/npm run build/);
      expect((await fetch(`${s.url}/api/health`)).status).toBe(200);
    } finally {
      await s.close();
      ctx.db.close();
    }
  });

  it('in development, page requests to the API server point at the Vite app', async () => {
    const res = await t.anon.fetch('/n/abc');
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/Vite/);
  });
});

describe('process entry (npm start)', () => {
  async function freePort(): Promise<number> {
    return new Promise((resolve) => {
      const srv = createServer();
      srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as AddressInfo).port; srv.close(() => resolve(p)); });
    });
  }

  it('boots in production from the CLI, serves the app, and exits cleanly on SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nb-entry-'));
    const dist = join(dir, 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    const port = await freePort();
    const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1',
        DATA_DIR: join(dir, 'data'), WEB_DIST: dist, AI_PROVIDER: 'mock', MAGIC_LINK_ENABLED: '1',
        PUBLIC_URL: `http://127.0.0.1:${port}`, ENV_FILE: join(dir, 'no.env'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout!.on('data', (d) => { out += String(d); });
    child.stderr!.on('data', (d) => { out += String(d); });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    try {
      const base = `http://127.0.0.1:${port}`;
      const end = Date.now() + 25_000;
      let up = false;
      while (Date.now() < end && !up) {
        try { up = (await fetch(`${base}/api/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 150)); }
      }
      expect(up, out).toBe(true);
      const page = await fetch(`${base}/n/xyz`);
      expect(await page.text()).toContain('root');
      expect(page.headers.get('content-security-policy')).toBe(APP_CSP);
      expect(out).toMatch(/\[server\] ready on/);
      expect(out).not.toMatch(/ExperimentalWarning/);
      // A session secret was generated and kept for the next start.
      expect(existsSync(join(dir, 'data', '.session-secret'))).toBe(true);
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  }, 40_000);

  it('refuses to start on invalid config with a clear message', async () => {
    const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'server/index.ts'], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: 'not-a-port', ENV_FILE: '/nonexistent/.env' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr!.on('data', (d) => { err += String(d); });
    const code = await new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
    expect(code).toBe(1);
    expect(err).toMatch(/\[config\] PORT must be a whole number/);
  }, 30_000);
});
