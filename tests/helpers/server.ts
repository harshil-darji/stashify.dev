// OWNER: S01 server-core (planner contract, frozen exports). In-process test server.
//   const t = await startTestServer();             // AI_PROVIDER=mock, temp DB, free port
//   const alice = await t.login('alice@example.com');
//   const res = await alice.post('/api/notes', { title: 'Hi' });
//   await t.close();
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { loadConfig, type Config } from '../../server/config';
import { CLI_ADAPTER_IDS, binEnvName } from '../../server/ai/provider/cli/engines';
import { createApp } from '../../server/app';
import type { Ctx } from '../../server/lib/http';

export interface TestClient {
  cookie: string;
  userId: string;
  get<T = any>(path: string): Promise<{ status: number; body: T }>;
  post<T = any>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
  patch<T = any>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
  put<T = any>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
  del<T = any>(path: string): Promise<{ status: number; body: T }>;
  /** Raw fetch with the session cookie (for SSE, binary uploads, redirects). */
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

export interface TestServer {
  url: string;
  ctx: Ctx;
  config: Config;
  login(email: string, name?: string): Promise<TestClient>;
  /** Unauthenticated client. */
  anon: TestClient;
  close(): Promise<void>;
}

function client(url: string, cookie: string, userId: string): TestClient {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: res.status, body: parsed as any };
  };
  return {
    cookie,
    userId,
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b ?? {}),
    patch: (p, b) => call('PATCH', p, b ?? {}),
    put: (p, b) => call('PUT', p, b ?? {}),
    del: (p) => call('DELETE', p),
    fetch: (p, init = {}) => fetch(url + p, { redirect: 'manual', ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } }),
  };
}

export async function startTestServer(env: Record<string, string> = {}): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), 'nb-test-'));
  const config = loadConfig({
    // The command-line AI tools point at nothing unless a test says otherwise, so no test ever
    // reaches a real, signed-in tool on this machine.
    ...Object.fromEntries(CLI_ADAPTER_IDS.filter((id) => id !== 'acp').map((id) => [binEnvName(id), join(dir, `no-such-${id}`)])),
    NODE_ENV: 'test',
    AI_PROVIDER: 'mock',
    SEARCH_PROVIDER: 'mock',
    DATA_DIR: dir,
    PUBLIC_URL: 'http://localhost:0',
    ...env,
  } as NodeJS.ProcessEnv);
  const { app, ctx } = createApp(config);
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let closing: Promise<void> | undefined;
  return {
    url,
    ctx,
    config,
    anon: client(url, '', ''),
    async login(email, name) {
      const res = await fetch(url + '/api/auth/dev-login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, name }),
      });
      if (res.status !== 200) throw new Error(`dev-login failed: ${res.status}`);
      const setCookie = res.headers.get('set-cookie') ?? '';
      const cookie = setCookie.split(';')[0];
      const body = (await res.json()) as { user: { id: string } };
      return client(url, cookie, body.user.id);
    },
    close: () => {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => {
          try { ctx.db.close(); } catch { /* already closed */ }
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
          resolve();
        });
        // Don't wait on keep-alive sockets or SSE streams a test left open.
        server.closeAllConnections();
      });
      return closing;
    },
  };
}

/** Insert a bare note row directly (no Yjs state). For AI/thread tests that don't need sync. */
export function insertNoteRow(ctx: Ctx, userId: string, o: { id?: string; title?: string; text?: string } = {}): string {
  const id = o.id ?? crypto.randomUUID();
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO notes (id, user_id, title, body_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, userId, o.title ?? 'Test note', o.text ?? '', now, now);
  return id;
}
