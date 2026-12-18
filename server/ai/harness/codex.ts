// Vendored from Plush (packages/harness/src/codex.ts), Apache-2.0. Trimmed for Stashify: no
// sandbox, no MCP endpoints (browser, team, connected apps) and no copying of the CLI's sign-in
// files; the CLI finds its own sign-in. Text-only turns turn off the shell tools and run the
// thread read-only. A web search turn (webSearchOnly) does the same and turns on Codex's own
// live web search (config web_search = "live"), which needs no approval and runs nothing local.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
	Harness,
	HarnessAdapter,
	HarnessPermissionRequest,
	Model,
	PermissionDecision,
	TurnEvent,
	TurnInput,
} from "./types";
import {
	type CliProc,
	DETECT_MS,
	runCapture,
	runTurnProcess,
	startCli,
} from "./spawn";
import { asEffort, effortsOf, parseJson, rec, str, versionOf } from "./util";

const NAME = "Codex";
export function codexAdapter(opts?: {
	bin?: string;
	env?: NodeJS.ProcessEnv;
}): HarnessAdapter {
	const bin = opts?.bin ?? "codex";
	return {
		id: "codex",
		webSearch: true,
		detect: () => detectCodex(bin, opts?.env),
		runTurn(input) {
			return runCodexTurn(bin, input);
		},
	};
}

async function detectCodex(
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
		const login = await runCapture(
			bin,
			["login", "status"],
			DETECT_MS,
			env,
		);
		const loginText = `${login.stdout}\n${login.stderr}`;
		let signedIn: boolean | null = null;
		if (/not logged|signed out|unauth/i.test(loginText)) {
			signedIn = false;
		} else if (/logged in/i.test(loginText)) {
			signedIn = true;
		}
		const models = (await listCodexModels(bin, env)) ?? readCodexCache(env);
		const problem =
			signedIn === false
				? `${NAME} is not signed in.`
				: models.length === 0
					? `${NAME} did not report any models.`
					: null;
		return {
			id: "codex",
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
		id: "codex",
		name: NAME,
		installed: false,
		version: null,
		signedIn: null,
		models: [],
		problem,
	};
}

async function listCodexModels(
	bin: string,
	env?: NodeJS.ProcessEnv,
): Promise<Model[] | null> {
	const proc = startCli({
		bin,
		args: ["app-server", "--stdio"],
		stdin: "pipe",
		timeoutMs: DETECT_MS,
		env,
	});
	try {
		proc.write(
			`${JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "stashify", version: "0" } },
			})}\n`,
		);
		let initialized = false;
		for await (const line of proc.lines()) {
			const obj = parseJson(line);
			if (!obj) {
				continue;
			}
			if (obj.id === 1 && !initialized) {
				initialized = true;
				proc.write(
					`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`,
				);
				proc.write(
					`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} })}\n`,
				);
				continue;
			}
			if (obj.id === 2) {
				const result = rec(obj.result);
				const data = result?.data;
				if (!Array.isArray(data)) {
					return [];
				}
				return data.flatMap((entry) => {
					const model = modelFromAppServer(entry);
					return model ? [model] : [];
				});
			}
		}
		return null;
	} catch {
		return null;
	} finally {
		proc.dispose();
	}
}

function modelFromAppServer(entry: unknown): Model | null {
	const obj = rec(entry);
	if (!obj || obj.hidden === true) {
		return null;
	}
	const id = str(obj.id) ?? str(obj.model);
	if (!id) {
		return null;
	}
	const effortsRaw = Array.isArray(obj.supportedReasoningEfforts)
		? obj.supportedReasoningEfforts.map((item) => rec(item)?.reasoningEffort)
		: [];
	return {
		id,
		label: str(obj.displayName) ?? id,
		efforts: effortsOf(effortsRaw),
		isDefault: obj.isDefault === true,
	};
}

/** Codex's own model list cache (not its sign-in): ~/.codex/models_cache.json. */
function readCodexCache(env: NodeJS.ProcessEnv = process.env): Model[] {
	const home = env.CODEX_HOME ?? join(homedir(), ".codex");
	try {
		const raw = readFileSync(join(home, "models_cache.json"), "utf8");
		const obj = parseJson(raw);
		const models = obj?.models;
		if (!Array.isArray(models)) {
			return [];
		}
		const out: Model[] = [];
		for (const entry of models) {
			const recEntry = rec(entry);
			if (!recEntry || recEntry.visibility === "hide") {
				continue;
			}
			const id = str(recEntry.slug);
			if (!id) {
				continue;
			}
			const levels = recEntry.supported_reasoning_levels;
			const efforts = Array.isArray(levels)
				? effortsOf(levels.map((level) => rec(level)?.effort))
				: [];
			out.push({
				id,
				label: str(recEntry.display_name) ?? id,
				efforts,
				isDefault: false,
			});
		}
		const first = out[0];
		if (first) {
			first.isDefault = true;
		}
		return out;
	} catch {
		return [];
	}
}

/** Config for `codex app-server`. Per-thread settings go over JSON-RPC. */
function codexArgs(input: TurnInput): string[] {
	const args = ["app-server"];
	if (input.textOnly || input.webSearchOnly) {
		args.push(
			"-c",
			"features.shell_tool=false",
			"-c",
			"features.unified_exec=false",
		);
	}
	if (input.webSearchOnly) {
		args.push("-c", 'web_search="live"');
	}
	return args;
}

function threadParams(input: TurnInput): Record<string, unknown> {
	const instructions = input.bot.instructions;
	return {
		cwd: input.cwd,
		// Codex asks before every command and file change it does not know is
		// read-only. Each ask goes to the caller's decide() (absent: reject).
		approvalPolicy: "untrusted",
		sandbox:
			input.textOnly || input.webSearchOnly ? "read-only" : "workspace-write",
		...(input.bot.model ? { model: input.bot.model } : {}),
		...(instructions ? { developerInstructions: instructions } : {}),
	};
}

async function* runCodexTurn(
	bin: string,
	input: TurnInput,
): AsyncIterable<TurnEvent> {
	let sessionEmitted = false;
	let full = "";
	let curId: string | null = null;
	const streamed = new Set<string>();
	const fileChanges = new Map<string, unknown[]>();
	if (input.sessionId) {
		sessionEmitted = true;
		yield { type: "session", sessionId: input.sessionId };
	}
	let proc: CliProc | undefined;
	const send = (message: Record<string, unknown>) =>
		proc?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	const append = (id: string, text: string): TurnEvent[] => {
		const sep = id !== curId && full ? "\n\n" : "";
		curId = id;
		full += sep + text;
		return [{ type: "text.delta", text: sep + text }];
	};
	const fail = (message: string): TurnEvent[] => {
		proc?.endInput();
		return [{ type: "error", message }];
	};
	yield* runTurnProcess(
		bin,
		codexArgs(input),
		{ cwd: input.cwd, signal: input.signal, env: input.env },
		(line) => {
			const obj = parseJson(line);
			if (!obj) return [];
			const method = str(obj.method);
			const params = rec(obj.params);
			if (method && obj.id !== undefined) {
				return answerServerRequest(
					obj,
					method,
					params,
					input,
					fileChanges,
					send,
				);
			}
			if (!method) {
				if (obj.error) {
					return fail(str(rec(obj.error)?.message) ?? "Codex failed.");
				}
				const result = rec(obj.result);
				if (obj.id === 1) {
					send({ method: "initialized" });
					send({
						id: 2,
						method: input.sessionId ? "thread/resume" : "thread/start",
						params: {
							...threadParams(input),
							...(input.sessionId ? { threadId: input.sessionId } : {}),
						},
					});
				} else if (obj.id === 2) {
					const threadId = str(rec(result?.thread)?.id) ?? input.sessionId;
					if (!threadId) return fail("Codex did not start a thread.");
					send({
						id: 3,
						method: "turn/start",
						params: {
							threadId,
							input: [{ type: "text", text: input.prompt }],
							...(input.bot.effort && asEffort(input.bot.effort)
								? { effort: input.bot.effort }
								: {}),
						},
					});
					if (!sessionEmitted) {
						sessionEmitted = true;
						return [{ type: "session", sessionId: threadId }];
					}
				}
				return [];
			}
			const item = rec(params?.item);
			const itemId = str(item?.id);
			if (method === "item/agentMessage/delta") {
				const id = str(params?.itemId) ?? "";
				const delta = str(params?.delta);
				streamed.add(id);
				return delta ? append(id, delta) : [];
			}
			if (method === "item/started" || method === "item/completed") {
				if (str(item?.type) === "fileChange" && itemId) {
					fileChanges.set(
						itemId,
						Array.isArray(item?.changes) ? item.changes : [],
					);
				}
				const tool = item
					? toolFromItem(item, method, input.webSearchOnly === true)
					: null;
				if (tool) return [tool];
				if (
					method === "item/completed" &&
					str(item?.type) === "agentMessage" &&
					itemId &&
					!streamed.has(itemId)
				) {
					const text = str(item?.text);
					return text ? append(itemId, text) : [];
				}
				return [];
			}
			if (method === "turn/completed") {
				proc?.endInput();
				const turn = rec(params?.turn);
				if (str(turn?.status) === "failed") {
					return [
						{
							type: "error",
							message: str(rec(turn?.error)?.message) ?? "Codex failed.",
						},
					];
				}
				return [{ type: "text.done", text: full }];
			}
			return [];
		},
		(started) => {
			proc = started;
			send({
				id: 1,
				method: "initialize",
				params: { clientInfo: { name: "stashify", version: "0" } },
			});
		},
	);
}

/** Forwards Codex approval asks to decide(); declines anything else it asks. */
async function* answerServerRequest(
	obj: Record<string, unknown>,
	method: string,
	params: Record<string, unknown> | null,
	input: TurnInput,
	fileChanges: Map<string, unknown[]>,
	send: (message: Record<string, unknown>) => void,
): AsyncIterable<TurnEvent> {
	const asks: HarnessPermissionRequest[] = [];
	if (method === "item/commandExecution/requestApproval") {
		const command = str(params?.command) ?? "";
		asks.push({
			kind: "execute",
			title: command,
			toolName: "shell",
			input: {
				command,
				...(str(params?.cwd) ? { cwd: str(params?.cwd) } : {}),
			},
		});
	} else if (method === "item/fileChange/requestApproval") {
		// One ask per path, so the broker checks every file the patch touches.
		for (const change of fileChanges.get(str(params?.itemId) ?? "") ?? []) {
			const record = rec(change);
			const path = str(record?.path);
			if (!path) {
				asks.length = 0;
				break;
			}
			const kind = rec(record?.kind);
			const changeKind = str(record?.kind) ?? str(kind?.type);
			const movedTo = str(kind?.move_path) ?? str(kind?.movePath);
			const ask = (target: string, remove: boolean) =>
				asks.push({
					kind: remove ? "delete" : "edit",
					title: target,
					toolName: "write",
					input: {
						path: target,
						diff: str(record?.diff) ?? "",
						...(remove ? { kind: "delete" } : {}),
					},
				});
			ask(path, changeKind === "delete" || movedTo !== null);
			if (movedTo !== null) ask(movedTo, false);
		}
	} else {
		send({
			id: obj.id,
			error: {
				code: -32601,
				message: "Stashify does not support this request.",
			},
		});
		return;
	}
	let allowed = asks.length > 0;
	for (const ask of asks) {
		yield { type: "permission.request", ...ask };
		let decision: PermissionDecision | undefined;
		try {
			decision = await input.decide?.(ask);
		} catch {
			decision = "reject";
		}
		if (
			decision !== "allow" &&
			decision !== "allow-once" &&
			decision !== "always-allow"
		) {
			allowed = false;
			break;
		}
	}
	send({ id: obj.id, result: { decision: allowed ? "accept" : "decline" } });
}

const TOOL_ITEMS: Record<string, string> = {
	commandExecution: "command_execution",
	mcpToolCall: "mcp_tool_call",
	fileChange: "file_change",
};

function toolFromItem(
	item: Record<string, unknown>,
	method: string,
	webSearch = false,
): TurnEvent | null {
	// A web search turn reports Codex's searches, so the caller can tell one ran.
	const kind =
		webSearch && str(item.type) === "webSearch"
			? "web_search"
			: TOOL_ITEMS[str(item.type) ?? ""];
	const id = str(item.id);
	if (!kind || !id) return null;
	const name = str(item.tool) ?? str(item.server) ?? kind;
	if (method === "item/started") {
		return { type: "tool.started", id, name };
	}
	const exitCode = item.exitCode;
	const status = str(item.status);
	const failed =
		status === "failed" ||
		status === "declined" ||
		(typeof exitCode === "number" && exitCode !== 0);
	return {
		type: "tool.finished",
		id,
		name,
		status: failed ? "error" : "done",
	};
}
