// OWNER: S20 e2e-harness (planner reference implementation).
// Builds the client once, starts the real server (mock AI, temp DB, free port), waits for
// health, exports E2E_BASE_URL, and returns a teardown that stops the server.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function waitFor(url: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not start: ${url}`);
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = process.cwd();
  if (!process.env.E2E_SKIP_BUILD || !existsSync(join(root, 'web', 'dist', 'index.html'))) {
    execFileSync('npx', ['vite', 'build'], { cwd: root, stdio: 'inherit' });
  }
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'nb-e2e-'));
  const baseURL = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DATA_DIR: dataDir,
      PUBLIC_URL: baseURL,
      SESSION_SECRET: 'e2e-secret',
      AI_PROVIDER: 'mock',
      SEARCH_PROVIDER: 'mock',
      ENABLE_DEV_LOGIN: '1',
      MAGIC_LINK_ENABLED: '1',
      AI_MOCK_DELAY_MS: process.env.AI_MOCK_DELAY_MS ?? '150',
    },
  });
  await waitFor(`${baseURL}/api/health`, 30_000);
  process.env.E2E_BASE_URL = baseURL;
  return async () => {
    child.kill('SIGTERM');
  };
}
