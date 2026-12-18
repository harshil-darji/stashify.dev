// Vendored from Plush (packages/harness/src/grok.ts), Apache-2.0. Trimmed for Stashify: Plush gives
// Grok a fresh HOME with a link to the owner's ~/.grok/auth.json; Stashify never moves or links a
// CLI's sign-in, so Grok runs with the server's own HOME and finds its sign-in itself. No MCP
// servers. Text-only turns run with --tools "" and deny reads of the CLIs' own folders.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import type {
	Effort,
	Harness,
	HarnessAdapter,
	Model,
	TurnEvent,
	TurnInput,
} from "./types";
import { runAcpTurn } from "./acp";
import { DETECT_MS, runCapture } from "./spawn";
import { effortsOf, parseJson, rec, str, versionOf } from "./util";

const NAME = "Grok";
const FALLBACK_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh"];

export interface GrokAdapterOptions {
	bin?: string;
	env?: NodeJS.ProcessEnv;
}

export function grokAdapter(opts?: GrokAdapterOptions): HarnessAdapter {
	const bin = opts?.bin ?? "grok";
	return {
		id: "grok",
		detect: () => detectGrok(bin, opts?.env),
		runTurn(input) {
			return runGrokTurn(bin, input);
		},
	};
}

async function detectGrok(
	bin: string,
	env?: NodeJS.ProcessEnv,
): Promise<Harness> {
	try {
		const versionRun = await runCapture(bin, ["--version"], DETECT_MS, env);
		const version = versionOf(versionRun.stdout);
		if (versionRun.code !== 0 || !version) {
			return dead(
				versionRun.code === 124
					? `${NAME} did not respond in time.`
					: `${NAME} is not installed.`,
			);
		}
		const listed = await runCapture(bin, ["models"], DETECT_MS, env);
		const signedIn = parseGrokSignedIn(
			listed.stdout,
			listed.stderr,
			listed.code,
		);
		const models = mergeGrokModels(
			parseGrokModels(listed.stdout),
			readGrokCache(env),
		);
		const problem =
			signedIn === false
				? `${NAME} is not signed in.`
				: models.length === 0
					? `${NAME} did not report any models.`
					: null;
		return {
			id: "grok",
			name: NAME,
			installed: true,
			version,
			signedIn,
			models,
			problem,
		};
	} catch {
		return dead(`${NAME} is not installed.`);
	}
}

function dead(problem: string): Harness {
	return {
		id: "grok",
		name: NAME,
		installed: false,
		version: null,
		signedIn: null,
		models: [],
		problem,
	};
}

function parseGrokSignedIn(
	stdout: string,
	stderr: string,
	code: number | null,
): boolean | null {
	const text = `${stdout}\n${stderr}`;
	if (/not logged|sign in|please log|unauth/i.test(text)) {
		return false;
	}
	if (/logged in/i.test(text)) {
		return true;
	}
	if (code !== 0) {
		return false;
	}
	return null;
}

function parseGrokModels(stdout: string): Model[] {
	const defaultMatch = stdout.match(/Default model:\s+(\S+)/i);
	const defaultId = defaultMatch?.[1];
	const models: Model[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		const match = line.match(/^\s*[-*]\s+(\S+)/);
		const id = match?.[1];
		if (!id) {
			continue;
		}
		models.push({
			id,
			label: id,
			efforts: FALLBACK_EFFORTS,
			isDefault: id === defaultId || /\(default\)/i.test(line),
		});
	}
	return models;
}

/** Grok's own model list cache (not its sign-in): ~/.grok/models_cache.json. */
function readGrokCache(
	env: NodeJS.ProcessEnv = process.env,
): Map<string, Model> {
	const out = new Map<string, Model>();
	try {
		const raw = readFileSync(
			join(userHome(env), ".grok", "models_cache.json"),
			"utf8",
		);
		const obj = parseJson(raw);
		const models = rec(obj?.models);
		if (!models) {
			return out;
		}
		for (const [id, entry] of Object.entries(models)) {
			const info = rec(rec(entry)?.info) ?? rec(entry);
			if (!info || info.hidden === true) {
				continue;
			}
			const effortsList = Array.isArray(info.reasoning_efforts)
				? info.reasoning_efforts.map(
						(item) => rec(item)?.id ?? rec(item)?.value,
					)
				: [];
			out.set(id, {
				id: str(info.id) ?? id,
				label: str(info.name) ?? id,
				efforts:
					effortsOf(effortsList).length > 0
						? effortsOf(effortsList)
						: FALLBACK_EFFORTS,
				isDefault: false,
			});
		}
	} catch {
		return out;
	}
	return out;
}

function mergeGrokModels(listed: Model[], cached: Map<string, Model>): Model[] {
	if (listed.length === 0) {
		return [...cached.values()].map((model, index) => ({
			...model,
			isDefault: index === 0,
		}));
	}
	return listed.map((model) => {
		const extra = cached.get(model.id);
		if (!extra) {
			return model;
		}
		return {
			id: model.id,
			label: extra.label || model.label,
			efforts: extra.efforts.length > 0 ? extra.efforts : model.efforts,
			isDefault: model.isDefault,
		};
	});
}

const REJECTED = "Permission rejected. Grok cancelled the turn.";

function userHome(env: NodeJS.ProcessEnv = process.env): string {
	const home = env.HOME;
	return home && home.length > 0 ? home : homedir();
}

/** Reads Grok must never make, even with tools on: the CLIs' own folders and SSH keys. */
function grokDeny(env: NodeJS.ProcessEnv = process.env): string[] {
	const home = userHome(env);
	return [
		`Read(${join(home, ".grok")}/**)`,
		`Read(${join(home, ".claude")}/**)`,
		`Read(${join(home, ".claude.json")})`,
		`Read(${join(home, ".ssh")}/**)`,
	];
}

function grokArgs(input: TurnInput, deny: string[]): string[] {
	const args: string[] = ["--permission-mode", "default"];
	if (input.textOnly) args.push("--tools", "");
	for (const rule of deny) {
		args.push("--deny", rule);
	}
	const instructions = input.bot.instructions;
	if (instructions) {
		args.push("--rules", instructions);
	}
	args.push("agent", "--no-leader");
	if (input.bot.model) {
		args.push("--model", input.bot.model);
	}
	if (input.bot.effort) {
		args.push("--reasoning-effort", input.bot.effort);
	}
	args.push("stdio");
	return args;
}

// A mise shim resolves its installation from the host home, before isolation.
async function grokExecutable(
	bin: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
	if (bin !== "grok") return bin;
	const path = env.PATH?.split(delimiter)
		.map((dir) => join(dir, bin))
		.find(existsSync);
	if (path && basename(realpathSync(path)) === "mise") {
		const located = await runCapture(
			realpathSync(path),
			["which", bin],
			DETECT_MS,
			env,
		);
		if (located.code === 0) return located.stdout.trim();
	}
	return bin;
}

async function* runGrokTurn(
	bin: string,
	input: TurnInput,
): AsyncIterable<TurnEvent> {
	if (input.signal.aborted) {
		return;
	}
	const cwd = realpathSync(input.cwd);
	let root = cwd;
	while (!existsSync(join(root, ".git")) && dirname(root) !== root)
		root = dirname(root);
	const scope = existsSync(join(root, ".git")) ? root : cwd;
	for (let dir = cwd; ; dir = dirname(dir)) {
		const unmanaged = [
			".mcp.json",
			".grok",
			".claude",
			".claude.json",
			".cursor",
		].find((name) => existsSync(join(dir, name)));
		if (unmanaged) {
			yield {
				type: "error",
				message: `Grok workspace contains unmanaged configuration: ${unmanaged} in ${dir}. Move or delete it, then try again. Stashify gives Grok its settings itself.`,
			};
			return;
		}
		if (dir === scope) break;
	}
	const env = input.env ?? process.env;
	yield* runAcpTurn(
		{
			bin: await grokExecutable(bin, env),
			args: grokArgs(input, grokDeny(env)),
			env,
		},
		input,
		{
			agentName: "Grok",
			rejectedMessage: REJECTED,
			configureSession: false,
			instructionsInPrompt: false,
		},
	);
}
