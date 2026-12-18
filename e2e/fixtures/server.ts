// OWNER: S20 e2e-harness. Starts the real server (production mode, mock AI, mock search,
// temp DB, free port) as a child process. Used by global-setup for the shared server, and by
// specs that need a dedicated server with different env (e.g. AI_DISABLED=1):
//
//   const srv = await startAppServer({ AI_DISABLED: '1' });
//   const ctx = await browser.newContext({ baseURL: srv.baseURL });
//   …
//   await srv.stop();
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { cliToolsEnv } from './cliTools';

export interface AppServer {
  baseURL: string;
  port: number;
  dataDir: string;
  stop(): Promise<void>;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, ms: number, child: ChildProcess): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not become healthy: ${url}`);
}

/**
 * Environment every e2e server gets (callers may override any key). The command-line AI tools
 * all point at nothing, so no run ever reaches a real, signed-in tool on this machine.
 */
export function e2eServerEnv(port: number, dataDir: string, baseURL: string): Record<string, string> {
  return {
    ...cliToolsEnv([]),
    NODE_ENV: 'production',
    PORT: String(port),
    DATA_DIR: dataDir,
    PUBLIC_URL: baseURL,
    SESSION_SECRET: 'e2e-secret-not-for-production',
    AI_PROVIDER: 'mock',
    SEARCH_PROVIDER: 'mock',
    ENABLE_DEV_LOGIN: '1',
    MAGIC_LINK_ENABLED: '1',
    AI_MOCK_DELAY_MS: process.env.AI_MOCK_DELAY_MS ?? '150',
  };
}

/**
 * Start `server/index.ts` with tsx in a child process and wait for /api/health.
 * The client must already be built (global-setup builds web/dist once per run).
 */
export async function startAppServer(env: Record<string, string> = {}): Promise<AppServer> {
  const root = process.cwd();
  // A caller that needs the port up front (e.g. for ALLOWED_ORIGINS) passes PORT from freePort().
  const port = env.PORT ? Number(env.PORT) : await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'nb-e2e-'));
  const baseURL = `http://127.0.0.1:${port}`;
  // Run node with the tsx loader directly (not through npx) so SIGTERM reaches the server itself.
  const child = spawn(process.execPath, ['--import', 'tsx', join(root, 'server', 'index.ts')], {
    cwd: root,
    stdio: ['ignore', process.env.E2E_SERVER_LOGS ? 'inherit' : 'ignore', 'inherit'],
    env: { ...process.env, ...e2eServerEnv(port, dataDir, baseURL), ...env },
  });
  try {
    await waitForHealth(`${baseURL}/api/health`, 30_000, child);
  } catch (e) {
    child.kill('SIGKILL');
    throw e;
  }
  let stopped = false;
  return {
    baseURL,
    port,
    dataDir,
    async stop() {
      if (stopped) return;
      stopped = true;
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
        child.kill('SIGTERM');
        // Keep-alive sockets can hold server.close(); don't let teardown hang.
        const timer = setTimeout(() => child.kill('SIGKILL'), 3_000);
        await exited;
        clearTimeout(timer);
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
