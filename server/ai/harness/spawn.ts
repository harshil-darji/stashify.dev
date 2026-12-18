// Vendored from Plush (packages/harness/src/spawn.ts), Apache-2.0. Stashify runs no sandbox,
// so turns launch the CLI directly; stderr is capped.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { createInterface } from "node:readline";
import type { TurnEvent } from "./types";
import { lastLine } from "./util";

export const DETECT_MS = 5_000;
/** Keep at most this much of a CLI's stderr: it is for short error messages. */
export const STDERR_MAX = 64 * 1024;

function killGroup(child: ChildProcess): void {
	const pid = child.pid;
	if (pid == null) {
		return;
	}
	if (process.platform === "win32") {
		// Windows has no process groups; taskkill /T takes the whole tree.
		spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
			stdio: "ignore",
			windowsHide: true,
		}).on("error", () => {});
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		// Process group may already be gone.
	}
	try {
		child.kill("SIGKILL");
	} catch {
		// Child may already be gone.
	}
}

export interface CliProc {
	write(text: string): void;
	/** Close stdin so a CLI blocked on the next request can exit. */
	endInput(): void;
	lines(): AsyncIterable<string>;
	wait(): Promise<{ code: number | null; stderr: string }>;
	dispose(): void;
}

export function startCli(opts: {
	bin: string;
	args: string[];
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	signal?: AbortSignal;
	stdin?: "ignore" | "pipe";
	timeoutMs?: number;
}): CliProc {
	const isWin = process.platform === "win32";
	const cmd = isWin
		? windowsCommand(opts.bin, process.env)
		: { file: opts.bin, args: [] };
	let child: ChildProcess;
	try {
		child = spawn(cmd.file, [...cmd.args, ...opts.args], {
			cwd: opts.cwd,
			env: opts.env,
			stdio: [opts.stdin === "pipe" ? "pipe" : "ignore", "pipe", "pipe"],
			// On Windows, detached opens a console window per CLI.
			detached: !isWin,
			windowsHide: true,
		});
	} catch (error) {
		return failedCli(error);
	}

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
		if (stderr.length > STDERR_MAX) stderr = stderr.slice(-STDERR_MAX);
	});
	child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
		if (error.code !== "EPIPE") stderr += `${error.message}\n`;
	});

	let settled = false;
	let timedOut = false;
	const wait = new Promise<{ code: number | null; stderr: string }>(
		(resolve) => {
			const finish = (code: number | null, errText: string) => {
				if (settled) {
					return;
				}
				settled = true;
				resolve({ code, stderr: errText });
			};
			child.on("error", (error) => {
				const code = "code" in error && error.code === "ENOENT" ? 127 : 1;
				finish(code, error.message);
			});
			child.on("close", (code) => {
				finish(timedOut ? 124 : code, stderr);
			});
		},
	);

	const abort = () => {
		killGroup(child);
	};
	const timer =
		opts.timeoutMs != null
			? setTimeout(() => {
					timedOut = true;
					abort();
				}, opts.timeoutMs)
			: undefined;
	opts.signal?.addEventListener("abort", abort, { once: true });
	if (opts.signal?.aborted) {
		abort();
	}

	const dispose = () => {
		if (timer) {
			clearTimeout(timer);
		}
		opts.signal?.removeEventListener("abort", abort);
		abort();
	};
	let inputEnded = false;

	return {
		write(text: string) {
			try {
				child.stdin?.write(text);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
			}
		},
		endInput() {
			if (inputEnded) {
				return;
			}
			inputEnded = true;
			child.stdin?.end();
		},
		async *lines() {
			if (!child.stdout) {
				return;
			}
			const rl = createInterface({ input: child.stdout });
			try {
				for await (const line of rl) {
					yield line;
				}
			} finally {
				rl.close();
			}
		},
		wait() {
			return wait.finally(() => {
				if (timer) {
					clearTimeout(timer);
				}
				opts.signal?.removeEventListener("abort", abort);
			});
		},
		dispose,
	};
}

/**
 * Node cannot spawn npm's .cmd shims without a shell, and cmd.exe would cut a
 * prompt at its first newline. So find the shim on PATH and launch the target
 * it names: node runs a .js/.cjs/.mjs script, and any other file is spawned
 * at the path next to the shim. A shim that names no target is spawned as given.
 */
export function windowsCommand(
	bin: string,
	env: NodeJS.ProcessEnv,
	path: typeof win32 = win32,
): { file: string; args: string[] } {
	if (
		(path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) &&
		existsSync(bin)
	) {
		if (/\.[cm]?js$/i.test(bin)) return { file: process.execPath, args: [bin] };
		return { file: bin, args: [] };
	}
	const dirs = (env.Path ?? env.PATH ?? "").split(path.delimiter);
	const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";");
	for (const dir of dirs.filter(Boolean)) {
		for (const ext of exts) {
			const file = path.join(dir, bin + ext);
			if (!existsSync(file)) continue;
			if (/^\.(exe|com)$/i.test(ext)) return { file, args: [] };
			if (!/^\.(cmd|bat)$/i.test(ext)) continue;
			// "%_prog%" "%dp0%\cli.js" %*  or  "%dp0%\claude.exe" / "%~dp0\grok" %*
			const target = /"%~?dp0%?\\?([^"]+)"\s+%\*/i.exec(
				readFileSync(file, "utf8"),
			)?.[1];
			if (!target) return { file: bin, args: [] };
			const resolved = path.join(dir, target.replaceAll("\\", path.sep));
			if (!/\.[cm]?js$/i.test(resolved)) return { file: resolved, args: [] };
			const node = path.join(dir, "node.exe");
			return {
				file: existsSync(node) ? node : "node",
				args: [resolved],
			};
		}
	}
	return { file: bin, args: [] };
}

function failedCli(error: unknown): CliProc {
	const message = error instanceof Error ? error.message : String(error);
	return {
		write() {},
		endInput() {},
		async *lines() {},
		wait: async () => ({ code: 127, stderr: message }),
		dispose() {},
	};
}

export async function runCapture(
	bin: string,
	args: string[],
	timeoutMs = DETECT_MS,
	env?: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const proc = startCli({ bin, args, stdin: "ignore", timeoutMs, env });
	const out: string[] = [];
	for await (const line of proc.lines()) {
		out.push(line);
	}
	const { code, stderr } = await proc.wait();
	return { code, stdout: out.join("\n"), stderr };
}

export async function* runTurnProcess(
	bin: string,
	args: string[],
	input: {
		cwd: string;
		signal: AbortSignal;
		env?: NodeJS.ProcessEnv;
	},
	handleLine: (line: string) => TurnEvent[] | AsyncIterable<TurnEvent>,
	/** Called once with the process when the CLI reads stdin (stream-json input). */
	onStart?: (proc: CliProc) => void,
): AsyncIterable<TurnEvent> {
	if (input.signal.aborted) {
		return;
	}
	const proc = startCli({
		bin,
		args,
		cwd: input.cwd,
		env: input.env,
		signal: input.signal,
		stdin: onStart ? "pipe" : "ignore",
	});
	onStart?.(proc);
	let emittedError = false;
	try {
		for await (const line of proc.lines()) {
			if (input.signal.aborted) {
				return;
			}
			for await (const event of handleLine(line)) {
				if (event.type === "error") {
					emittedError = true;
				}
				yield event;
			}
		}
	} finally {
		if (input.signal.aborted) {
			proc.dispose();
		}
	}
	if (input.signal.aborted) {
		void proc.wait();
		return;
	}
	const { code, stderr } = await proc.wait();
	if (input.signal.aborted) {
		return;
	}
	if (code !== 0) {
		if (!emittedError) {
			yield {
				type: "error",
				message: lastLine(stderr) ?? `Command exited with code ${code}`,
			};
		}
		return;
	}
	if (!emittedError) {
		yield { type: "done" };
	}
}
