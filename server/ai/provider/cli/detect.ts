// Is each command-line tool installed, and which version? Runs `<tool> --version` only:
// never a login, never a look at credential files.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_ENGINES, type CliEngine } from '../../../../shared/aiEngine';
import { scrubEnv } from './env';
import { runCli } from './run';

export const VERSION_TIMEOUT_MS = 5_000;

export interface Detected { installed: boolean; version: string | null }

/** A version line made safe to show: printable, short, no paths. */
export function cleanVersion(stdout: string): string | null {
  const line = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return null;
  // eslint-disable-next-line no-control-regex
  const s = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[^\x20-\x7e]/g, '').replace(/(?:\/[\w.@+-]+){2,}/g, '…').trim();
  return s ? s.slice(0, 80) : null;
}

export async function detectCli(bin: string, env: NodeJS.ProcessEnv = process.env): Promise<Detected> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'stashify-cli-'));
    const r = await runCli({ bin, args: ['--version'], stdin: '', cwd: dir, env: scrubEnv(env), timeoutMs: VERSION_TIMEOUT_MS, maxOutputBytes: 64 * 1024 });
    if (r.code !== 0) return { installed: true, version: null };
    return { installed: true, version: cleanVersion(r.stdout) ?? cleanVersion(r.stderr) };
  } catch (e) {
    const kind = (e as { kind?: string }).kind;
    // Found but slow or odd: it is there, we just can't read its version.
    if (kind === 'timeout' || kind === 'too_much_output' || kind === 'not_executable') return { installed: kind !== 'not_executable', version: null };
    return { installed: false, version: null };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function detectAll(bins: Record<CliEngine, string>, env?: NodeJS.ProcessEnv): Promise<Record<CliEngine, Detected>> {
  const entries = await Promise.all(CLI_ENGINES.map(async (id) => [id, await detectCli(bins[id], env)] as const));
  return Object.fromEntries(entries) as Record<CliEngine, Detected>;
}
