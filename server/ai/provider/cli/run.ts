// Run one command-line tool: no shell, its own process group, a timeout and an AbortSignal that
// both kill the whole tree, and a cap on what we keep of its output.
import { spawn } from 'node:child_process';

export const CLI_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** After SIGTERM, how long a tool gets to exit before SIGKILL. */
const KILL_GRACE_MS = 1500;

export interface CliRunOptions {
  bin: string;
  args: string[];
  /** Written to stdin, which is then closed (empty string = just close it). */
  stdin: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Per stream (stdout and stderr each). */
  maxOutputBytes?: number;
}

export interface CliRunResult {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

export type CliRunFailure = 'not_found' | 'not_executable' | 'timeout' | 'aborted' | 'too_much_output' | 'spawn_failed';

export class CliRunError extends Error {
  constructor(public kind: CliRunFailure, message: string) { super(message); }
}

/** Kill the process and everything it started (its process group on POSIX). */
function killTree(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') process.kill(pid, sig);
    else process.kill(-pid, sig);
  } catch {
    try { process.kill(pid, sig); } catch { /* already gone */ }
  }
}

export function runCli(o: CliRunOptions): Promise<CliRunResult> {
  const cap = o.maxOutputBytes ?? CLI_MAX_OUTPUT_BYTES;
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) {
      reject(new CliRunError('aborted', 'cancelled'));
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.bin, o.args, {
        cwd: o.cwd,
        env: o.env,
        shell: false,
        windowsHide: true,
        // Its own process group, so a kill reaches anything the tool started.
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      reject(new CliRunError('spawn_failed', (e as Error).message));
      return;
    }

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let failure: CliRunError | null = null;
    let settled = false;
    let graceTimer: NodeJS.Timeout | null = null;

    const stop = (f: CliRunError) => {
      if (failure) return;
      failure = f;
      killTree(child.pid, 'SIGTERM');
      graceTimer = setTimeout(() => killTree(child.pid, 'SIGKILL'), KILL_GRACE_MS);
      graceTimer.unref();
    };

    const timer = setTimeout(() => stop(new CliRunError('timeout', 'timed out')), o.timeoutMs);
    const onAbort = () => stop(new CliRunError('aborted', 'cancelled'));
    o.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    child.stdout!.on('data', (b: Buffer) => {
      if (outBytes + b.length > cap) { stop(new CliRunError('too_much_output', 'too much output')); return; }
      outBytes += b.length;
      out.push(b);
    });
    child.stderr!.on('data', (b: Buffer) => {
      // Keep the start of stderr only; it is for short error messages.
      if (errBytes >= cap) return;
      const keep = b.subarray(0, cap - errBytes);
      errBytes += keep.length;
      err.push(keep);
    });
    child.stdin!.on('error', () => { /* the tool may exit before reading stdin */ });

    child.on('error', (e: NodeJS.ErrnoException) => {
      const kind: CliRunFailure = e.code === 'ENOENT' ? 'not_found' : e.code === 'EACCES' ? 'not_executable' : 'spawn_failed';
      finish(() => reject(new CliRunError(kind, e.code ?? 'spawn failed')));
    });
    child.on('close', (code, sig) => {
      if (graceTimer) clearTimeout(graceTimer);
      // The tool is gone; make sure nothing it started lingers in its group.
      if (failure) killTree(child.pid, 'SIGKILL');
      finish(() => {
        if (failure) reject(failure);
        else resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), code, signal: sig });
      });
    });

    child.stdin!.end(o.stdin);
  });
}
