// Vendored from Plush (packages/harness/src/acp.ts), Apache-2.0: a client for agents that speak
// the Agent Client Protocol over stdio. Trimmed for Stashify: no sandbox, no MCP servers (every
// session gets an empty list), and no copying of an agent's sign-in files into a sandbox home.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
import { DETECT_MS, runCapture, startCli } from "./spawn";
import {
	askQuestions,
	effortsOf,
	lastLine,
	parseJson,
	rec,
	str,
	versionOf,
} from "./util";

export interface AcpLaunch {
	bin: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
}

export interface AcpProviderSpec {
	id: Harness["id"];
	name: string;
	bin: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
	versionArgs?: string[] | null;
	fallbackModels?: Model[];
	configValues?: readonly { configId: string; value: string }[];
	resumeMethod?: "load" | "resume";
	reapplyConfigOnResume?: boolean;
	transformPrompt?: (prompt: string) => string;
	/** How the owner signs in, in a terminal, with the agent's own tool. */
	signIn?: string;
}

interface Inbox {
	next(): Promise<Record<string, unknown> | null>;
}

function rpc(message: unknown): string {
	return `${JSON.stringify(message)}\n`;
}

function sameId(left: unknown, right: unknown): boolean {
	return left === right;
}

function rpcError(message: Record<string, unknown>): string {
	const error = rec(message.error);
	return str(error?.message) ?? str(message.message) ?? "ACP agent failed.";
}

function initializeParams(version: 1 | 2): Record<string, unknown> {
	if (version === 2) {
		return {
			protocolVersion: 2,
			capabilities: {},
			info: { name: "stashify", version: "0" },
		};
	}
	return {
		protocolVersion: 1,
		clientCapabilities: {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		},
		clientInfo: { name: "stashify", version: "0" },
	};
}

function agentCapabilities(result: unknown): Record<string, unknown> | null {
	const root = rec(result);
	return rec(root?.capabilities) ?? rec(root?.agentCapabilities);
}

function protocolVersion(result: unknown): number {
	const version = rec(result)?.protocolVersion;
	return typeof version === "number" ? version : 1;
}

function retryAsV1(message: Record<string, unknown>): boolean {
	const code = rec(message.error)?.code;
	return code === -32022 || code === -32602 || code === -32600;
}

function createInbox(lines: AsyncIterable<string>, signal: AbortSignal): Inbox {
	const queue: Array<Record<string, unknown> | null> = [];
	let waiting: (() => void) | null = null;
	let closed = false;
	const wake = () => {
		const resolveWaiting = waiting;
		waiting = null;
		resolveWaiting?.();
	};
	void (async () => {
		try {
			for await (const line of lines) {
				if (signal.aborted) break;
				const message = parseJson(line);
				if (message) {
					queue.push(message);
					wake();
				}
			}
		} finally {
			closed = true;
			wake();
		}
	})();
	return {
		async next() {
			for (;;) {
				const message = queue.shift();
				if (message) return message;
				if (queue.length === 0 && closed) return null;
				await new Promise<void>((resolvePromise) => {
					if (queue.length > 0 || closed) {
						resolvePromise();
						return;
					}
					waiting = resolvePromise;
				});
			}
		},
	};
}

async function untilId(
	inbox: Inbox,
	id: number | string,
	signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
	for (;;) {
		if (signal.aborted) return null;
		const message = await inbox.next();
		if (!message) return null;
		if (sameId(message.id, id)) return message;
	}
}

function toolUpdates(message: Record<string, unknown>): TurnEvent[] {
	if (message.method !== "session/update") return [];
	const update = rec(rec(message.params)?.update);
	const kind = str(update?.sessionUpdate);
	if (kind !== "tool_call" && kind !== "tool_call_update") return [];
	const call = rec(update?.toolCall) ?? update;
	const id =
		str(call?.toolCallId) ??
		str(call?.id) ??
		str(update?.toolCallId) ??
		str(update?.id);
	if (!id) return [];
	const title = str(call?.title) ?? str(update?.title);
	const named = title ? { name: title } : {};
	const status = str(call?.status) ?? str(update?.status);
	if (status === "completed" || status === "failed") {
		return [
			{
				type: "tool.finished",
				id,
				...named,
				status: status === "failed" ? "error" : "done",
			},
		];
	}
	return [{ type: "tool.started", id, ...named }];
}

function agentMessage(message: Record<string, unknown>): {
	id: string;
	append: boolean;
	text: string;
} | null {
	if (message.method !== "session/update") return null;
	const update = rec(rec(message.params)?.update);
	const kind = str(update?.sessionUpdate);
	const id = str(update?.messageId) ?? "agent";
	if (kind === "agent_message_chunk") {
		const content = rec(update?.content);
		const text = str(content?.text);
		return text ? { id, append: true, text } : null;
	}
	if (kind !== "agent_message") return null;
	const content = Array.isArray(update?.content) ? update.content : [];
	const text = content
		.map((entry) => str(rec(entry)?.text) ?? "")
		.filter(Boolean)
		.join("");
	return { id, append: false, text };
}

function completedState(message: Record<string, unknown>): string | null {
	if (message.method !== "session/update") return null;
	const update = rec(rec(message.params)?.update);
	if (str(update?.sessionUpdate) !== "state_update") return null;
	if (str(update?.state) !== "idle") return null;
	return str(update?.stopReason) ?? "end_turn";
}

function permissionFrom(
	message: Record<string, unknown>,
): HarnessPermissionRequest {
	const params = rec(message.params);
	const subject = rec(params?.subject);
	const tool = rec(subject?.toolCall) ?? rec(params?.toolCall) ?? {};
	const meta = rec(tool._meta);
	const command = str(subject?.command);
	const toolName =
		str(tool.name) ?? str(tool.toolName) ?? str(meta?.["x.ai/tool.name"]) ?? "";
	return {
		kind: str(tool.kind) ?? str(subject?.type) ?? "other",
		title: str(params?.title) ?? str(tool.title) ?? toolName,
		toolName,
		input:
			command !== null
				? { command, ...(str(subject?.cwd) ? { cwd: str(subject?.cwd) } : {}) }
				: "rawInput" in tool
					? tool.rawInput
					: {},
	};
}

function normalizeDecision(
	value: PermissionDecision | undefined,
): "allow-once" | "reject" {
	return value === "allow-once" || value === "always-allow" || value === "allow"
		? "allow-once"
		: "reject";
}

function permissionOutcome(
	decision: "allow-once" | "reject",
	options: unknown,
): Record<string, unknown> {
	const ranked =
		decision === "allow-once"
			? ["allow_once"]
			: ["reject_once", "reject_always"];
	const list = Array.isArray(options) ? options : [];
	for (const want of ranked) {
		for (const entry of list) {
			const option = rec(entry);
			if (!option) continue;
			if (option.kind === want) {
				const optionId = str(option.optionId);
				if (optionId) return { outcome: "selected", optionId };
			}
		}
	}
	return { outcome: "cancelled" };
}

function systemPromptSupported(initializeResult: unknown): boolean {
	const capabilities = agentCapabilities(initializeResult);
	const session = rec(capabilities?.session);
	return Boolean(session && Object.hasOwn(session, "systemPrompt"));
}

interface ConfigValue {
	value: string;
	label: string;
}

interface ConfigOption {
	configId: string;
	category: string | null;
	currentValue: string | null;
	values: ConfigValue[];
}

function configOption(value: unknown): ConfigOption | null {
	const option = rec(value);
	const configId = str(option?.configId) ?? str(option?.id);
	if (!configId) return null;
	const rawOptions = Array.isArray(option?.options) ? option.options : [];
	const selectEntries = rawOptions.flatMap((entry) => {
		const item = rec(entry);
		if (item && Array.isArray(item.options)) {
			return item.options.flatMap((grouped) => {
				const groupedItem = rec(grouped);
				return groupedItem ? [groupedItem] : [];
			});
		}
		return item ? [item] : [];
	});
	return {
		configId,
		category: str(option?.category),
		currentValue: str(option?.currentValue),
		values: selectEntries.flatMap((entry) => {
			const value = str(entry.value) ?? str(entry.id) ?? str(entry);
			return value
				? [{ value, label: str(entry.name) ?? str(entry.label) ?? value }]
				: [];
		}),
	};
}

function configOptions(result: unknown): ConfigOption[] {
	const list = rec(result)?.configOptions;
	if (!Array.isArray(list)) return [];
	return list.flatMap((entry) => {
		const option = configOption(entry);
		return option ? [option] : [];
	});
}

function modelCatalog(options: ConfigOption[]): {
	models: Model[];
	efforts: Effort[];
} {
	const modelOption = options.find(
		(option) => option.category === "model" || option.configId === "model",
	);
	const effortOption = options.find(
		(option) =>
			option.category === "thought_level" ||
			option.configId === "thought_level" ||
			option.configId === "reasoning_effort",
	);
	const efforts = effortOption
		? effortsOf(effortOption.values.map((entry) => entry.value))
		: [];
	const models = (modelOption?.values ?? []).map((entry) => ({
		id: entry.value,
		label: entry.label,
		efforts,
		isDefault: entry.value === modelOption?.currentValue,
	}));
	if (models.length > 0 && !models.some((model) => model.isDefault)) {
		const first = models[0];
		if (first) first.isDefault = true;
	}
	return { models, efforts };
}

async function configureSession(
	proc: { write(text: string): void },
	inbox: Inbox,
	signal: AbortSignal,
	sessionId: string,
	created: Record<string, unknown>,
	input: TurnInput,
	nextId: number,
	configValues: readonly { configId: string; value: string }[] = [],
	reapplyOnResume = false,
): Promise<{ error?: string; nextId: number }> {
	const options = configOptions(created.result);
	const requests: { configId: string; value: string }[] = [];
	const model = options.find(
		(option) => option.category === "model" || option.configId === "model",
	);
	if (
		model &&
		input.bot.model &&
		input.bot.model !== "agent-default" &&
		(reapplyOnResume || model.currentValue !== input.bot.model)
	) {
		requests.push({ configId: model.configId, value: input.bot.model });
	} else if (
		reapplyOnResume &&
		options.length === 0 &&
		input.bot.model &&
		input.bot.model !== "agent-default"
	) {
		requests.push({ configId: "model", value: input.bot.model });
	}
	const effort = options.find(
		(option) =>
			option.category === "thought_level" ||
			option.configId === "thought_level" ||
			option.configId === "reasoning_effort",
	);
	if (
		effort &&
		input.bot.effort &&
		(reapplyOnResume || effort.currentValue !== input.bot.effort) &&
		(effort.values.length === 0 ||
			effort.values.some((entry) => entry.value === input.bot.effort))
	) {
		requests.push({ configId: effort.configId, value: input.bot.effort });
	} else if (reapplyOnResume && options.length === 0 && input.bot.effort) {
		requests.push({ configId: "thought_level", value: input.bot.effort });
	}
	for (const fixed of configValues) {
		const option = options.find(
			(entry) =>
				entry.configId === fixed.configId || entry.category === fixed.configId,
		);
		if (
			option &&
			(reapplyOnResume || option.currentValue !== fixed.value) &&
			(option.values.length === 0 ||
				option.values.some((entry) => entry.value === fixed.value))
		) {
			requests.push({ configId: option.configId, value: fixed.value });
		} else if (reapplyOnResume && options.length === 0) {
			requests.push({ configId: fixed.configId, value: fixed.value });
		}
	}
	for (const request of requests) {
		const id = nextId;
		nextId += 1;
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id,
				method: "session/set_config_option",
				params: { sessionId, ...request, type: "id" },
			}),
		);
		const response = await untilId(inbox, id, signal);
		if (!response)
			return {
				nextId,
				error: "ACP agent ended while configuring the session.",
			};
		if (response.error) return { nextId, error: rpcError(response) };
	}
	return { nextId };
}

async function* finishEarly(
	proc: {
		endInput(): void;
		wait(): Promise<{ code: number | null; stderr: string }>;
	},
	input: TurnInput,
	emittedError: boolean,
	agentName: string,
): AsyncIterable<TurnEvent> {
	proc.endInput();
	const { code, stderr } = await proc.wait();
	if (input.signal.aborted || emittedError) return;
	yield {
		type: "error",
		message:
			code !== 0
				? (lastLine(stderr) ?? `Command exited with code ${code}`)
				: `${agentName} ended the turn without a result.`,
	};
}

export async function* runAcpTurn(
	launch: AcpLaunch,
	input: TurnInput,
	options?: {
		resumeMethod?: "load" | "resume";
		agentName?: string;
		rejectedMessage?: string;
		configureSession?: boolean;
		configValues?: readonly { configId: string; value: string }[];
		reapplyConfigOnResume?: boolean;
		transformPrompt?: (prompt: string) => string;
		instructionsInPrompt?: boolean;
	},
): AsyncIterable<TurnEvent> {
	if (input.signal.aborted) return;
	yield { type: "text.revisable" };
	const agentName = options?.agentName ?? "ACP agent";
	const proc = startCli({
		bin: launch.bin,
		args: launch.args,
		cwd: input.cwd,
		env: launch.env ?? input.env,
		signal: input.signal,
		stdin: "pipe",
	});
	let sessionId = input.sessionId;
	const onAbort = () => {
		if (!sessionId) return;
		proc.write(
			rpc({
				jsonrpc: "2.0",
				method: "session/cancel",
				params: { sessionId },
			}),
		);
	};
	input.signal.addEventListener("abort", onAbort);
	const inbox = createInbox(proc.lines(), input.signal);
	let emittedError = false;
	try {
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: initializeParams(2),
			}),
		);
		let initialized = await untilId(inbox, 1, input.signal);
		if (initialized?.error && retryAsV1(initialized)) {
			proc.write(
				rpc({
					jsonrpc: "2.0",
					id: 11,
					method: "initialize",
					params: initializeParams(1),
				}),
			);
			initialized = await untilId(inbox, 11, input.signal);
		}
		if (input.signal.aborted) return;
		if (!initialized) {
			yield* finishEarly(proc, input, emittedError, agentName);
			return;
		}
		if (initialized.error) {
			emittedError = true;
			yield { type: "error", message: rpcError(initialized) };
			return;
		}
		const capabilities = agentCapabilities(initialized.result);
		const loadSession = capabilities?.loadSession === true;
		const advertisedResume =
			rec(capabilities?.sessionCapabilities)?.resume != null;
		const negotiatedVersion = protocolVersion(initialized.result);
		const resumeMethod =
			options?.resumeMethod ??
			((negotiatedVersion >= 2 || advertisedResume) && !loadSession
				? "resume"
				: "load");
		if (input.sessionId && !loadSession && resumeMethod !== "resume") {
			emittedError = true;
			yield {
				type: "error",
				message: `This ${agentName} does not support session resume.`,
			};
			return;
		}
		const params: Record<string, unknown> = {
			cwd: resolve(input.cwd),
			// Stashify's turns are text only: no MCP servers, ever.
			mcpServers: [],
		};
		if (input.sessionId) params.sessionId = input.sessionId;
		let prompt = input.prompt;
		if (input.bot.instructions && options?.instructionsInPrompt !== false) {
			if (systemPromptSupported(initialized.result)) {
				params.systemPrompt = {
					mode: "append",
					content: [{ type: "text", text: input.bot.instructions }],
				};
			} else {
				prompt = `${input.bot.instructions}\n\n${input.prompt}`;
			}
		}
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id: 2,
				method: input.sessionId
					? resumeMethod === "resume"
						? "session/resume"
						: "session/load"
					: "session/new",
				params,
			}),
		);
		const created = await untilId(inbox, 2, input.signal);
		if (!created) {
			yield* finishEarly(proc, input, emittedError, agentName);
			return;
		}
		if (input.signal.aborted) return;
		if (created.error) {
			emittedError = true;
			yield { type: "error", message: rpcError(created) };
			return;
		}
		sessionId = input.sessionId ?? str(rec(created.result)?.sessionId);
		if (!sessionId) {
			emittedError = true;
			yield { type: "error", message: `${agentName} did not start a session.` };
			return;
		}
		yield { type: "session", sessionId };
		let promptId = 3;
		if (options?.configureSession !== false) {
			const configured = await configureSession(
				proc,
				inbox,
				input.signal,
				sessionId,
				created,
				input,
				promptId,
				options?.configValues ?? [],
				Boolean(input.sessionId && options?.reapplyConfigOnResume),
			);
			if (configured.error) {
				emittedError = true;
				yield { type: "error", message: configured.error };
				return;
			}
			promptId = configured.nextId;
		}
		if (options?.transformPrompt) {
			prompt = options.transformPrompt(prompt);
		}
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id: promptId,
				method: "session/prompt",
				params: {
					sessionId,
					prompt: [{ type: "text", text: prompt }],
				},
			}),
		);
		const messageTexts = new Map<string, string>();
		const fullText = () => [...messageTexts.values()].join("");
		let full = "";
		let toolSinceText = false;
		let rejected = false;
		let promptAccepted = negotiatedVersion < 2;
		const finishStop = function* (stop: string | null): Generator<TurnEvent> {
			if (stop === "cancelled") {
				if (full) yield { type: "text.done", text: full };
				yield {
					type: "cancelled",
					message: rejected
						? (options?.rejectedMessage ??
							"Permission rejected. The agent cancelled the turn.")
						: `${agentName} cancelled the turn.`,
				};
				return;
			}
			if (stop === "error") {
				yield { type: "error", message: `${agentName} ended with an error.` };
				return;
			}
			yield { type: "text.done", text: full };
			yield { type: "done" };
		};
		for (;;) {
			if (input.signal.aborted) return;
			const message = await inbox.next();
			if (!message) break;
			if (sameId(message.id, promptId) && (message.result || message.error)) {
				if (message.error) {
					emittedError = true;
					yield { type: "error", message: rpcError(message) };
					return;
				}
				const stop = str(rec(message.result)?.stopReason);
				if (negotiatedVersion < 2 || stop) {
					for (const event of finishStop(stop)) yield event;
					if (stop === "error") emittedError = true;
					return;
				}
				promptAccepted = true;
				continue;
			}
			const completed = completedState(message);
			if (promptAccepted && completed) {
				for (const event of finishStop(completed)) yield event;
				if (completed === "error") emittedError = true;
				return;
			}
			if (message.method === "_x.ai/ask_user_question") {
				// Probed on Grok 1.0.104: params.questions has the same shape as Claude's
				// AskUserQuestion. It accepts { outcome: "accepted", answers: { [question]:
				// answer } } or { outcome: "cancelled" }.
				const answers = await askQuestions(
					rec(message.params)?.questions,
					input,
				);
				proc.write(
					rpc({
						jsonrpc: "2.0",
						id: message.id,
						result: answers
							? { outcome: "accepted", answers }
							: { outcome: "cancelled" },
					}),
				);
				continue;
			}
			if (message.method === "session/request_permission") {
				const request = permissionFrom(message);
				yield { type: "permission.request", ...request };
				const decision = normalizeDecision(await input.decide?.(request));
				if (decision === "reject") rejected = true;
				proc.write(
					rpc({
						jsonrpc: "2.0",
						id: message.id,
						result: {
							outcome: permissionOutcome(
								decision,
								rec(message.params)?.options,
							),
						},
					}),
				);
				continue;
			}
			for (const event of toolUpdates(message)) {
				toolSinceText = true;
				yield event;
			}
			const part = agentMessage(message);
			if (part) {
				const previous = messageTexts.get(part.id) ?? "";
				if (part.append) {
					// Text after a tool call or in a new message is a new paragraph,
					// not a continuation of the narration before it.
					const fresh =
						(toolSinceText || !messageTexts.has(part.id)) && full !== "";
					const chunk = fresh ? `\n\n${part.text}` : part.text;
					toolSinceText = false;
					messageTexts.set(part.id, previous + chunk);
					yield { type: "text.delta", text: chunk, id: part.id };
				} else if (part.text !== previous) {
					messageTexts.set(part.id, part.text);
					if (part.text.startsWith(previous)) {
						yield {
							type: "text.delta",
							text: part.text.slice(previous.length),
							id: part.id,
						};
					} else if (!previous) {
						yield { type: "text.delta", text: part.text, id: part.id };
					}
				}
				full = fullText();
			}
		}
		if (input.signal.aborted) return;
		yield* finishEarly(proc, input, emittedError, agentName);
	} finally {
		input.signal.removeEventListener("abort", onAbort);
		if (input.signal.aborted) proc.dispose();
		else proc.endInput();
		await proc.wait();
	}
}

async function probeAcp(launch: AcpLaunch): Promise<{
	ok: boolean;
	signedIn: boolean | null;
	models: Model[];
	problem: string | null;
}> {
	const cwd = mkdtempSync(join(tmpdir(), "stashify-acp-probe-"));
	const proc = startCli({
		bin: launch.bin,
		args: launch.args,
		cwd,
		env: launch.env,
		stdin: "pipe",
		timeoutMs: DETECT_MS,
	});
	const inbox = createInbox(proc.lines(), new AbortController().signal);
	try {
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: initializeParams(2),
			}),
		);
		let initialized = await untilId(inbox, 1, new AbortController().signal);
		if (initialized?.error && retryAsV1(initialized)) {
			proc.write(
				rpc({
					jsonrpc: "2.0",
					id: 11,
					method: "initialize",
					params: initializeParams(1),
				}),
			);
			initialized = await untilId(inbox, 11, new AbortController().signal);
		}
		if (!initialized || initialized.error) {
			return {
				ok: false,
				signedIn: null,
				models: [],
				problem: initialized
					? rpcError(initialized)
					: "did not answer ACP initialize",
			};
		}
		proc.write(
			rpc({
				jsonrpc: "2.0",
				id: 2,
				method: "session/new",
				params: { cwd, mcpServers: [] },
			}),
		);
		const created = await untilId(inbox, 2, new AbortController().signal);
		if (!created) {
			return {
				ok: false,
				signedIn: null,
				models: [],
				problem: "did not create an ACP session",
			};
		}
		if (created.error) {
			const message = rpcError(created);
			return {
				ok: false,
				signedIn:
					/auth|login|sign.?in|credential|api.?key|unauthorized|forbidden/i.test(
						message,
					)
						? false
						: null,
				models: [],
				problem: message,
			};
		}
		const catalog = modelCatalog(configOptions(created.result));
		return { ok: true, signedIn: true, models: catalog.models, problem: null };
	} finally {
		proc.endInput();
		proc.dispose();
		await proc.wait();
		rmSync(cwd, { recursive: true, force: true });
	}
}

function fallbackModels(spec: AcpProviderSpec): Model[] {
	return (
		spec.fallbackModels ?? [
			{
				id: "agent-default",
				label: "Agent default",
				efforts: [],
				isDefault: true,
			},
		]
	);
}

function dead(spec: AcpProviderSpec, problem: string): Harness {
	return {
		id: spec.id,
		name: spec.name,
		installed: false,
		version: null,
		signedIn: null,
		models: [],
		problem,
	};
}

async function detectAcp(spec: AcpProviderSpec): Promise<Harness> {
	let version: string | null = null;
	if (spec.versionArgs !== null) {
		try {
			const versionRun = await runCapture(
				spec.bin,
				spec.versionArgs ?? ["--version"],
				DETECT_MS,
				spec.env,
			);
			version = versionOf(versionRun.stdout);
			if (versionRun.code !== 0 || !version) {
				return dead(
					spec,
					versionRun.code === 124
						? `${spec.name} did not respond in time.`
						: `${spec.name} is not installed.`,
				);
			}
		} catch {
			return dead(spec, `${spec.name} is not installed.`);
		}
	}
	const probe = await probeAcp({
		bin: spec.bin,
		args: spec.args,
		env: spec.env,
	});
	if (!probe.ok) {
		return {
			id: spec.id,
			name: spec.name,
			installed: true,
			version,
			signedIn: probe.signedIn,
			models: fallbackModels(spec),
			problem:
				probe.signedIn === false
					? `${spec.name} is not signed in.`
					: `${spec.name} did not speak ACP: ${probe.problem}`,
		};
	}
	return {
		id: spec.id,
		name: spec.name,
		installed: true,
		version,
		signedIn: probe.signedIn,
		models: probe.models.length > 0 ? probe.models : fallbackModels(spec),
		problem: null,
	};
}

function acpLaunch(spec: AcpProviderSpec): AcpLaunch {
	return { bin: spec.bin, args: spec.args, env: spec.env };
}

export function acpAdapter(spec: AcpProviderSpec): HarnessAdapter {
	return {
		id: spec.id,
		detect: () => detectAcp(spec),
		runTurn(input) {
			return (async function* () {
				let launch: AcpLaunch;
				try {
					launch = acpLaunch(spec);
				} catch (error) {
					yield {
						type: "error" as const,
						message: error instanceof Error ? error.message : String(error),
					};
					return;
				}
				yield* runAcpTurn(launch, input, {
					agentName: spec.name,
					resumeMethod: spec.resumeMethod,
					configValues: spec.configValues,
					reapplyConfigOnResume: spec.reapplyConfigOnResume,
					transformPrompt: spec.transformPrompt,
				});
			})();
		},
	};
}
