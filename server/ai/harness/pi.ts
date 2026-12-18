// Vendored from Plush (packages/harness/src/pi.ts), Apache-2.0. Trimmed for Stashify: no sandbox
// agent dir (Plush copies Pi's auth.json and settings into one) and no MCP servers; detect() asks
// Pi itself for its models instead of opening its auth file. Text-only turns run with --no-tools.
import { resolve } from "node:path";
import type {
	Effort,
	Harness,
	HarnessAdapter,
	HarnessPermissionRequest,
	Model,
	PermissionDecision,
	TurnEvent,
	TurnInput,
} from "./types";
import { type CliProc, runCapture, runTurnProcess, startCli } from "./spawn";
import { asEffort, parseJson, rec, str, versionOf } from "./util";

const APPROVAL_EXTENSION_PATH = resolve(
	import.meta.dirname,
	"pi-approval-extension.mjs",
);

const PI_PROVIDER_ENV_KEYS = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"OPENROUTER_API_KEY",
	"XAI_API_KEY",
	"GROQ_API_KEY",
	"FIREWORKS_API_KEY",
	"TOGETHER_API_KEY",
	"DEEPSEEK_API_KEY",
	"MISTRAL_API_KEY",
	"MOONSHOT_API_KEY",
	"KIMI_API_KEY",
	"QWEN_API_KEY",
	"DASHSCOPE_API_KEY",
	"AWS_BEARER_TOKEN_BEDROCK",
	"AI_GATEWAY_API_KEY",
] as const;

const PI_REASONING_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh"];

export function piAdapter(
	bin = "pi",
	opts?: { env?: NodeJS.ProcessEnv },
): HarnessAdapter {
	return {
		id: "pi",
		async detect(): Promise<Harness> {
			const ver = await runCapture(bin, ["--version"], 5000, opts?.env);
			if (ver.code !== 0) {
				return {
					id: "pi",
					name: "Pi",
					installed: false,
					version: null,
					signedIn: null,
					models: [],
					problem: "Pi CLI is not installed.",
				};
			}
			const version = versionOf(ver.stdout) ?? versionOf(ver.stderr);
			const hasAuth = hasPiKeyEnv(opts?.env ?? process.env);
			const probed = await probeModels(bin, opts?.env);
			const signedIn =
				!probed.authError && (hasAuth || probed.models.length > 0);
			const problem = !signedIn
				? (probed.problem ?? "Pi is not signed in.")
				: probed.models.length === 0
					? (probed.problem ?? "Pi did not report any models.")
					: null;
			return {
				id: "pi",
				name: "Pi",
				installed: true,
				version,
				signedIn,
				models: probed.models,
				problem,
			};
		},

		async *runTurn(input: TurnInput): AsyncIterable<TurnEvent> {
			const args = ["--mode", "rpc", "--extension", APPROVAL_EXTENSION_PATH];
			if (input.ephemeral && !input.sessionId) {
				args.push("--no-session");
			}
			if (input.sessionId) {
				args.push("--session", input.sessionId);
			}
			if (input.textOnly) {
				args.push("--no-tools");
			}
			if (input.bot.model) {
				args.push("--model", input.bot.model);
			}
			const effort = asEffort(input.bot.effort);
			if (effort) {
				args.push("--thinking", effort);
			}
			const instructions = input.bot.instructions.trim();
			if (instructions) {
				args.push("--append-system-prompt", instructions);
			}
			args.push("--no-mcp");

			let activeProc: CliProc | null = null;
			let full = "";
			let sawDelta = false;
			let sessionEmitted = false;
			let agentEnded = false;
			let settled = false;

			for await (const event of runTurnProcess(
				bin,
				args,
				{
					cwd: input.cwd,
					signal: input.signal,
					env: input.env,
				},
				async function* handleLine(line) {
					const obj = parseJson(line);
					if (!obj) return;
					const type = str(obj.type);

					if (type === "response") {
						const id = str(obj.id);
						if (id === "stashify-state" && obj.success === true) {
							const data = rec(obj.data);
							const sid = str(data?.sessionFile) ?? str(data?.sessionId);
							if (sid && !sessionEmitted) {
								sessionEmitted = true;
								yield { type: "session", sessionId: sid };
							}
							return;
						}
						if (id === "stashify-prompt" && obj.success === false) {
							settled = true;
							activeProc?.endInput();
							yield {
								type: "error",
								message: str(obj.error) ?? "Pi failed.",
							};
							return;
						}
						return;
					}

					if (type === "session") {
						const sid = str(obj.sessionFile) ?? str(obj.sessionId);
						if (sid && !sessionEmitted) {
							sessionEmitted = true;
							yield { type: "session", sessionId: sid };
						}
						return;
					}

					if (type === "message_update") {
						const ev = rec(obj.assistantMessageEvent);
						const evType = str(ev?.type);
						if (evType === "text_delta") {
							const delta = str(ev?.delta);
							if (delta) {
								sawDelta = true;
								full += delta;
								yield { type: "text.delta", text: delta };
							}
						} else if (evType === "error") {
							settled = true;
							activeProc?.endInput();
							yield {
								type: "error",
								message:
									str(rec(ev?.error)?.errorMessage) ??
									str(ev?.reason) ??
									"Pi failed.",
							};
						}
						return;
					}

					if (type === "message_end") {
						const msg = rec(obj.message);
						if (str(msg?.role) !== "assistant") return;
						if (str(msg?.stopReason) === "error") {
							settled = true;
							activeProc?.endInput();
							yield {
								type: "error",
								message: str(msg?.errorMessage) ?? "Pi failed.",
							};
							return;
						}
						if (!sawDelta) {
							const text = extractMessageText(msg?.content);
							if (text) {
								full += text;
								yield { type: "text.delta", text };
							}
						}
						return;
					}

					if (type === "tool_execution_start") {
						const id = str(obj.toolCallId) ?? "";
						const name = str(obj.toolName) ?? "tool";
						const detail = toolDetail(rec(obj.args));
						yield {
							type: "tool.started",
							id,
							name,
							...(detail ? { detail } : {}),
						};
						return;
					}

					if (type === "tool_execution_end") {
						const id = str(obj.toolCallId) ?? "";
						const name = str(obj.toolName) ?? "tool";
						const status = obj.isError === true ? "error" : "done";
						yield { type: "tool.finished", id, name, status };
						return;
					}

					if (type === "extension_ui_request" && activeProc) {
						yield* handleUiRequest(obj, input, activeProc);
						return;
					}

					if (type === "auto_retry_end" && obj.success === false) {
						settled = true;
						activeProc?.endInput();
						yield {
							type: "error",
							message: str(obj.finalError) ?? "Pi failed.",
						};
						return;
					}

					if (type === "agent_end") {
						if (obj.willRetry !== true) {
							agentEnded = true;
							activeProc?.endInput();
						}
						return;
					}

					if (type === "agent_settled") {
						if (settled) return;
						settled = true;
						activeProc?.endInput();
						if (obj.aborted === true) {
							yield { type: "error", message: "Pi turn aborted." };
						} else {
							yield { type: "text.done", text: full };
						}
					}
				},
				(proc) => {
					activeProc = proc;
					send(proc, { id: "stashify-state", type: "get_state" });
					send(proc, {
						id: "stashify-prompt",
						type: "prompt",
						message: input.prompt,
					});
				},
			)) {
				if (event.type === "done" && !settled && agentEnded) {
					settled = true;
					yield { type: "text.done", text: full };
				}
				yield event;
			}
		},
	};
}

function send(proc: CliProc, msg: Record<string, unknown>): void {
	proc.write(`${JSON.stringify(msg)}\n`);
}

function isAllowed(decision: PermissionDecision | undefined): boolean {
	return (
		decision === "allow" ||
		decision === "allow-once" ||
		decision === "always-allow"
	);
}

/** A provider key in the environment counts as signed in; Pi's own auth file is never read. */
function hasPiKeyEnv(env: NodeJS.ProcessEnv): boolean {
	return PI_PROVIDER_ENV_KEYS.some((key) => Boolean(env[key]));
}

async function probeModels(
	bin: string,
	env?: NodeJS.ProcessEnv,
): Promise<{ models: Model[]; authError?: boolean; problem?: string }> {
	let proc: CliProc;
	try {
		proc = startCli({
			bin,
			args: ["--mode", "rpc", "--no-session"],
			stdin: "pipe",
			env,
		});
	} catch {
		return { models: [] };
	}

	const timer = setTimeout(() => proc.dispose(), 8000);
	try {
		send(proc, { id: "stashify-state", type: "get_state" });
		send(proc, { id: "stashify-models", type: "get_available_models" });

		let defaultId: string | null = null;
		let rawModels: unknown[] = [];
		let gotState = false;
		let gotModels = false;
		let problem: string | undefined;
		let authError = false;

		for await (const line of proc.lines()) {
			const obj = parseJson(line);
			if (!obj || str(obj.type) !== "response") continue;
			const id = str(obj.id);
			if (id === "stashify-state") {
				gotState = true;
				if (obj.success === true) {
					const model = rec(rec(obj.data)?.model);
					defaultId = formatPiModelId(str(model?.provider), str(model?.id));
				}
			} else if (id === "stashify-models") {
				gotModels = true;
				if (obj.success === true) {
					const data = rec(obj.data);
					if (Array.isArray(data?.models)) {
						rawModels = data.models;
					}
				} else {
					const err = str(obj.error);
					if (err) {
						problem = err;
						authError =
							/not signed in|unauthenticated|unauthorized|login|api key/i.test(
								err,
							);
					}
				}
			}
			if (gotState && gotModels) {
				proc.endInput();
				break;
			}
		}

		const models: Model[] = [];
		const seen = new Set<string>();
		for (const item of rawModels) {
			const row = rec(item);
			const modelId = formatPiModelId(str(row?.provider), str(row?.id));
			if (!modelId || seen.has(modelId)) continue;
			seen.add(modelId);
			const label = str(row?.name) ?? modelId;
			const efforts = row?.reasoning === true ? PI_REASONING_EFFORTS : [];
			models.push({
				id: modelId,
				label,
				efforts,
				isDefault: modelId === defaultId,
			});
		}
		if (models[0] && !models.some((m) => m.isDefault)) {
			models[0].isDefault = true;
		}
		return { models, authError, ...(problem ? { problem } : {}) };
	} catch {
		return { models: [] };
	} finally {
		clearTimeout(timer);
		proc.dispose();
	}
}

function formatPiModelId(
	provider: string | null | undefined,
	id: string | null | undefined,
): string | null {
	if (!id) return null;
	if (!provider || id.startsWith(`${provider}/`)) return id;
	return `${provider}/${id}`;
}

async function* handleUiRequest(
	obj: Record<string, unknown>,
	input: TurnInput,
	proc: CliProc,
): AsyncIterable<TurnEvent> {
	const reqId = str(obj.id);
	const method = str(obj.method);
	if (!reqId || !method) return;

	if (method === "confirm") {
		const ask = mapConfirmRequest(obj);
		yield { type: "permission.request", ...ask };
		const decision = await input.decide?.(ask);
		send(proc, {
			type: "extension_ui_response",
			id: reqId,
			confirmed: isAllowed(decision),
		});
		return;
	}

	if (method === "select") {
		const options = Array.isArray(obj.options)
			? obj.options.filter((item): item is string => typeof item === "string")
			: [];
		const question = str(obj.title) ?? "Choose an option";
		const answer = input.ask ? await input.ask({ question, options }) : null;
		if (answer !== null) {
			send(proc, { type: "extension_ui_response", id: reqId, value: answer });
		} else {
			send(proc, {
				type: "extension_ui_response",
				id: reqId,
				cancelled: true,
			});
		}
		return;
	}

	if (method === "input" || method === "editor") {
		const question = str(obj.title) ?? "Enter response";
		const answer = input.ask
			? await input.ask({ question, options: [] })
			: null;
		if (answer !== null) {
			send(proc, { type: "extension_ui_response", id: reqId, value: answer });
		} else {
			send(proc, {
				type: "extension_ui_response",
				id: reqId,
				cancelled: true,
			});
		}
	}
}

function mapConfirmRequest(
	obj: Record<string, unknown>,
): HarnessPermissionRequest {
	const title = str(obj.title);
	const message = str(obj.message);
	if (title === "plush:tool_approval" && message) {
		const parsed = parseJson(message);
		const toolName = str(parsed?.toolName) ?? "tool";
		const toolInput = rec(parsed?.input) ?? {};
		const detail = toolDetail(toolInput);
		return {
			kind: piToolKind(toolName),
			title: detail ?? toolName,
			toolName,
			input: toolInput,
		};
	}
	return {
		kind: "other",
		title: title ?? message ?? "Confirm",
		toolName: "confirm",
		input: {
			...(title ? { title } : {}),
			...(message ? { message } : {}),
		},
	};
}

function piToolKind(toolName: string): string {
	const lower = toolName.toLowerCase();
	if (lower === "bash" || lower === "powershell" || lower === "shell") {
		return "execute";
	}
	if (lower === "write" || lower === "edit") return "edit";
	if (
		lower === "read" ||
		lower === "grep" ||
		lower === "find" ||
		lower === "ls"
	) {
		return "read";
	}
	return "other";
}

function toolDetail(
	args: Record<string, unknown> | null | undefined,
): string | null {
	if (!args) return null;
	return (
		str(args.command) ??
		str(args.path) ??
		str(args.file_path) ??
		str(args.pattern)
	);
}

function extractMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const block of content) {
		const item = rec(block);
		if (str(item?.type) === "text") {
			out += str(item?.text) ?? "";
		}
	}
	return out;
}
