// OWNER: S20 e2e-harness.
// Builds the client once, starts the real server (mock AI, temp DB, free port), waits for
// health, exports E2E_BASE_URL to the workers, and returns a teardown that stops the server
// and removes its temp data dir.
//   E2E_SKIP_BUILD=1     reuse an existing web/dist
//   E2E_BASE_URL=<url>   use an already running server instead (nothing is started)
//   E2E_SERVER_LOGS=1    show the server's stdout
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startAppServer } from './server';

export default async function globalSetup(): Promise<() => Promise<void>> {
  if (process.env.E2E_BASE_URL) return async () => {};
  const root = process.cwd();
  if (!process.env.E2E_SKIP_BUILD || !existsSync(join(root, 'web', 'dist', 'index.html'))) {
    execFileSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: root, stdio: 'inherit' });
  }
  const srv = await startAppServer();
  process.env.E2E_BASE_URL = srv.baseURL;
  return async () => {
    await srv.stop();
  };
}
