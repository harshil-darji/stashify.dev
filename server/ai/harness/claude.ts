// Vendored from Plush (packages/harness/src/claude.ts), Apache-2.0. Trimmed for Stashify: no
// sandbox, no MCP endpoints (browser, team, connected apps) and no copying of the CLI's sign-in
// files; the CLI finds its own sign-in. Text-only turns run with --tools "", and a web search
// turn (webSearchOnly) with --tools WebSearch, its one ask approved or refused by decide().
import type {
	Harness,
	HarnessAdapter,
	HarnessPermissionRequest,
	PermissionDecision,
	TurnEvent,
	TurnInput,
} from "./types";
import {
	type CliProc,
	DETECT_MS,
	runCapture,
	runTurnProcess,
} from "./spawn";
import {
	askQuestions,
	EFFORTS,
	parseJson,
	rec,
	str,
	versionOf,
} from "./util";

const NAME = "Claude Code";

/** Claude reads this as the tool result when the broker denies a call. */
const DENIED_TOOL_MESSAGE =
	"The owner did not approve this action, so it did not run. Tell the owner in one short line what was not allowed and offer to try again once they approve it. Do not paste file contents, code, or command output into the chat instead.";

/** Claude reads this when the owner did not answer its question. */
const UNANSWERED_MESSAGE =
	"The owner did not answer. Stop here and do not ask again in chat.";

const MODELS = [
	{ id: "opus", label: "Opus", efforts: EFFORTS, isDefault: true },
	{ id: "sonnet", label: "Sonnet", efforts: EFFORTS, isDefault: false },
	{ id: "haiku", label: "Haiku", efforts: EFFORTS, isDefault: false },
];

export function claudeAdapter(opts?: {
	bin?: string;
	env?: NodeJS.ProcessEnv;
}): HarnessAdapter {
	const bin = opts?.bin ?? "claude";
	return {
		id: "claude",
		webSearch: true,
		detect: () => detectClaude(bin, opts?.env),
		runTurn(input) {
			return runClaudeTurn(bin, input);
		},
	};
}

async function detectClaude(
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
		const auth = await runCapture(bin, ["auth", "status"], DETECT_MS, env);
		const authJson = parseJson(auth.stdout.trim());
		let signedIn: boolean | null = null;
		if (authJson && typeof authJson.loggedIn === "boolean") {
			signedIn = authJson.loggedIn;
		} else if (/not logged|signed out|unauth/i.test(auth.stdout)) {
			signedIn = false;
		} else if (/logged in/i.test(auth.stdout)) {
			signedIn = true;
		}
		const problem = signedIn === false ? `${NAME} is not signed in.` : null;
		return {
			id: "claude",
			name: NAME,
			installed: true,
			version,
			signedIn,
			models: MODELS,
			problem,
		};
	} catch {
		return dead(`${NAME} is not installed.`);
	}
}

function dead(problem: string): Harness {
	return {
		id: "claude",
		name: NAME,
		installed: false,
		version: null,
		signedIn: null,
		models: [],
		problem,
	};
}

function claudeArgs(input: TurnInput): string[] {
	const args = [
		"-p",
		"--output-format",
		"stream-json",
		"--input-format",
		"stream-json",
		"--verbose",
		// Claude asks before edits and side-effecting commands; every ask comes
		// back over stdio, where the caller's decide() answers it (absent: reject).
		"--permission-mode",
		"default",
		"--permission-prompts",
		"host",
		"--permission-prompt-tool",
		"stdio",
		// Workspace settings files could carry allow rules that skip the ask.
		"--setting-sources",
		"user",
		"--include-partial-messages",
	];
	// A web search turn keeps Claude's own WebSearch tool and nothing else.
	if (input.webSearchOnly) args.push("--tools", "WebSearch");
	else if (input.textOnly) args.push("--tools", "");
	if (input.ephemeral) args.push("--no-session-persistence");
	// Strict config with no servers: no MCP at all, from any settings file.
	args.push(
		"--strict-mcp-config",
		"--mcp-config",
		JSON.stringify({ mcpServers: {} }),
		"--disallowedTools",
		[
			"mcp__*",
			"ListMcpResources",
			"ReadMcpResource",
			"ListMcpResourcesTool",
			"ReadMcpResourceTool",
			"ReadMcpResourceDirTool",
		].join(","),
	);
	if (input.bot.model) {
		args.push("--model", input.bot.model);
	}
	if (input.bot.effort) {
		args.push("--effort", input.bot.effort);
	}
	const instructions = input.bot.instructions;
	if (instructions) {
		args.push("--append-system-prompt", instructions);
	}
	if (input.sessionId) {
		args.push("--resume", input.sessionId);
	}
	return args;
}

async function* runClaudeTurn(
	bin: string,
	input: TurnInput,
): AsyncIterable<TurnEvent> {
	let sessionEmitted = false;
	let sawDelta = false;
	let full = "";
	let curId: string | null | undefined;
	const append = (text: string, events: TurnEvent[], fresh: boolean) => {
		const chunk = fresh && full ? `\n\n${text}` : text;
		full += chunk;
		events.push({ type: "text.delta", text: chunk });
	};
	if (input.sessionId) {
		sessionEmitted = true;
		yield { type: "session", sessionId: input.sessionId };
	}
	let proc: CliProc | undefined;
	const send = (message: unknown) =>
		proc?.write(`${JSON.stringify(message)}\n`);
	yield* runTurnProcess(
		bin,
		claudeArgs(input),
		{ cwd: input.cwd, signal: input.signal, env: input.env },
		(line) => {
			const obj = parseJson(line);
			if (!obj) {
				return [];
			}
			if (str(obj.type) === "control_request") {
				return answerControl(obj, input, send);
			}
			const events: TurnEvent[] = [];
			const sessionId = str(obj.session_id);
			if (sessionId && !sessionEmitted) {
				sessionEmitted = true;
				events.push({ type: "session", sessionId });
			}
			const type = str(obj.type);
			if (type === "stream_event") {
				const text = streamDeltaText(obj.event);
				if (text) {
					sawDelta = true;
					const id = str(obj.api_message_id);
					append(text, events, id !== curId);
					curId = id;
				}
			} else if (type === "assistant") {
				if (!sawDelta) {
					const text = assistantText(obj.message);
					if (text) {
						append(text, events, true);
					}
				}
				events.push(...toolStarts(obj.message));
			} else if (type === "user") {
				events.push(...toolEnds(obj.message));
			} else if (type === "result") {
				// One prompt per process: closing stdin lets Claude exit.
				proc?.endInput();
				if (obj.is_error === true) {
					events.push({
						type: "error",
						message: str(obj.result) ?? str(obj.error) ?? "Claude Code failed.",
					});
				} else {
					events.push({
						type: "text.done",
						text: full || (str(obj.result) ?? ""),
					});
				}
			}
			return events;
		},
		(started) => {
			proc = started;
			send({
				type: "control_request",
				request_id: "stashify-init",
				request: { subtype: "initialize" },
			});
			send({
				type: "user",
				message: { role: "user", content: input.prompt },
				parent_tool_use_id: null,
				session_id: input.sessionId ?? "",
			});
		},
	);
}

/** Forwards Claude's permission asks to the broker and answers with its decision. */
async function* answerControl(
	obj: Record<string, unknown>,
	input: TurnInput,
	send: (message: unknown) => void,
): AsyncIterable<TurnEvent> {
	const requestId = str(obj.request_id);
	const request = rec(obj.request);
	if (!requestId) return;
	if (str(request?.subtype) !== "can_use_tool") {
		send({
			type: "control_response",
			response: {
				subtype: "error",
				request_id: requestId,
				error: "Unsupported",
			},
		});
		return;
	}
	const toolName = str(request?.tool_name) ?? "";
	const toolInput = rec(request?.input) ?? {};
	if (toolName === "AskUserQuestion") {
		// Probed on Claude Code 2.1.337 (haiku, --permission-prompt-tool stdio): the ask
		// arrives as can_use_tool with input.questions[{question, header, options[{label,
		// description}], multiSelect}]. Allowing with updatedInput.answers set to
		// { [question]: answer } makes the tool return that answer to the model.
		const answers = await askQuestions(toolInput.questions, input);
		send({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: requestId,
				response: answers
					? { behavior: "allow", updatedInput: { ...toolInput, answers } }
					: { behavior: "deny", message: UNANSWERED_MESSAGE },
			},
		});
		return;
	}
	const asked: HarnessPermissionRequest = {
		kind:
			toolName === "Bash"
				? "execute"
				: /Write|Edit/.test(toolName)
					? "edit"
					: "other",
		title: str(request?.description) ?? toolName,
		toolName,
		input: toolInput,
	};
	yield { type: "permission.request", ...asked };
	let decision: PermissionDecision | undefined;
	try {
		decision = await input.decide?.(asked);
	} catch {
		decision = "reject";
	}
	const allowed =
		decision === "allow" ||
		decision === "allow-once" ||
		decision === "always-allow";
	send({
		type: "control_response",
		response: {
			subtype: "success",
			request_id: requestId,
			response: allowed
				? { behavior: "allow", updatedInput: toolInput }
				: { behavior: "deny", message: DENIED_TOOL_MESSAGE },
		},
	});
}

function streamDeltaText(event: unknown): string | null {
	const ev = rec(event);
	if (str(ev?.type) !== "content_block_delta") {
		return null;
	}
	const delta = rec(ev?.delta);
	if (str(delta?.type) !== "text_delta") {
		return null;
	}
	return str(delta?.text);
}

function assistantText(message: unknown): string | null {
	const msg = rec(message);
	const content = msg?.content;
	if (!Array.isArray(content)) {
		return null;
	}
	const parts: string[] = [];
	for (const block of content) {
		const recBlock = rec(block);
		if (str(recBlock?.type) === "text") {
			const text = str(recBlock?.text);
			if (text) {
				parts.push(text);
			}
		}
	}
	return parts.length > 0 ? parts.join("") : null;
}

function toolStarts(message: unknown): TurnEvent[] {
	const content = rec(message)?.content;
	if (!Array.isArray(content)) return [];
	const events: TurnEvent[] = [];
	for (const block of content) {
		const recBlock = rec(block);
		if (str(recBlock?.type) !== "tool_use") continue;
		const id = str(recBlock?.id);
		const raw = str(recBlock?.name) ?? "tool";
		const name = raw === "WebSearch" ? "web_search" : raw;
		if (!id) continue;
		const detail = toolDetail(recBlock?.input);
		events.push({
			type: "tool.started",
			id,
			name,
			...(detail ? { detail } : {}),
		});
	}
	return events;
}

function toolEnds(message: unknown): TurnEvent[] {
	const content = rec(message)?.content;
	if (!Array.isArray(content)) return [];
	const events: TurnEvent[] = [];
	for (const block of content) {
		const recBlock = rec(block);
		if (str(recBlock?.type) !== "tool_result") continue;
		const id = str(recBlock?.tool_use_id);
		if (!id) continue;
		events.push({
			type: "tool.finished",
			id,
			status: recBlock?.is_error === true ? "error" : "done",
		});
	}
	return events;
}

function toolDetail(input: unknown): string | undefined {
	const recInput = rec(input);
	if (!recInput) return undefined;
	const text =
		str(recInput.command) ?? str(recInput.file_path) ?? str(recInput.path);
	return clip(text);
}

function clip(text: string | null): string | undefined {
	if (!text) return undefined;
	return text.slice(0, 200);
}
