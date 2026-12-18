#!/usr/bin/env node
// Plush's fake CLI (packages/harness/test/fake-cli.mjs, Apache-2.0), for Stashify's tests. It
// plays Claude Code (stream-json), Codex (app-server), Grok and other ACP agents (agent stdio /
// acp / --acp) and Pi (--mode rpc), replaying FAKE_CLI_FIXTURE when set. Added for Stashify:
//   FAKE_CLI_REPLY     with no fixture, answer every prompt with this text ("Reply with OK" gets OK)
//   FAKE_CLI_REPLY_REPEAT  repeat the reply this many times (a flood of output)
//   FAKE_CLI_BEHAVIOR  auth: say "not logged in" on stderr and exit 1 for any turn;
//                      hang: start a grandchild process, then sleep FAKE_CLI_SLEEP_MS (30000)
//   FAKE_CLI_DELAY_MS  wait this long before answering
//   FAKE_CLI_LOG       append one JSON line per answered turn: tool, argv, cwd, prompt, secrets seen,
//                      pids and times
//   FAKE_CLI_SEARCH_FIXTURE  replay this transcript for a web search turn (Claude's --tools
//                      WebSearch, Codex's web_search="live"), so one server can search and answer
import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const searchTurn =
	args.some((arg, i) => arg === "--tools" && args[i + 1] === "WebSearch") ||
	args.includes('web_search="live"');
if (searchTurn && process.env.FAKE_CLI_SEARCH_FIXTURE) {
	process.env.FAKE_CLI_FIXTURE = process.env.FAKE_CLI_SEARCH_FIXTURE;
}
const started = Date.now();
const STASHIFY_SECRETS = [
	"SEALING_KEY",
	"SESSION_SECRET",
	"OWNER_SETUP_TOKEN",
	"OPENAI_API_KEY",
	"OPENAI_BASE_URL",
	"BRAVE_API_KEY",
	"GOOGLE_CLIENT_SECRET",
	"GOOGLE_CLIENT_ID",
	"SMTP_PASS",
	"SMTP_USER",
];
const argvFile = process.env.FAKE_CLI_ARGV_FILE;
if (argvFile) {
	writeFileSync(argvFile, JSON.stringify(args));
}
const envFile = process.env.FAKE_CLI_ENV_FILE;
if (envFile) {
	writeFileSync(
		envFile,
		JSON.stringify({
			home: process.env.HOME ?? null,
			secrets: STASHIFY_SECRETS.filter((key) => process.env[key] !== undefined),
		}),
	);
}

if (args.includes("--version") || args.includes("-v") || args.includes("-V")) {
	console.log(process.env.FAKE_CLI_VERSION ?? "fake 1.0.0");
	process.exit(0);
}

if (args.includes("auth") && args.includes("status")) {
	if (process.env.FAKE_CLI_AUTH_TEXT) {
		console.log(process.env.FAKE_CLI_AUTH_TEXT);
		process.exit(1);
	}
	console.log(
		JSON.stringify({ loggedIn: process.env.FAKE_CLI_SIGNED_IN !== "0" }),
	);
	process.exit(0);
}

if (args.includes("login") && args.includes("status")) {
	if (process.env.FAKE_CLI_SIGNED_IN === "0") {
		console.log("Not logged in");
		process.exit(1);
	}
	console.log("Logged in using ChatGPT");
	process.exit(0);
}

if (args[0] === "models") {
	if (process.env.FAKE_CLI_SIGNED_IN === "0") {
		console.error("Please log in");
		process.exit(1);
	}
	console.log(`You are logged in with grok.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.6`);
	process.exit(0);
}

const tool = args.includes("app-server")
	? "codex"
	: args.includes("agent") && args.includes("stdio")
		? "grok"
		: args.includes("--mode") && args.includes("rpc")
			? "pi"
			: args.includes("acp") || args.includes("--acp")
				? "acp"
				: "claude";
const behavior = process.env.FAKE_CLI_BEHAVIOR ?? "ok";
const replyMode =
	!process.env.FAKE_CLI_FIXTURE && process.env.FAKE_CLI_REPLY !== undefined;
let childPid;

if (behavior === "auth") {
	logTurn("");
	console.error("Error: not logged in. Please run login first.");
	process.exit(1);
}
if (behavior === "hang") {
	const child = spawn(
		process.execPath,
		["-e", `setTimeout(() => {}, ${process.env.FAKE_CLI_SLEEP_MS ?? 30000})`],
		{ stdio: "ignore" },
	);
	childPid = child.pid;
	logTurn("");
	await delay(Number(process.env.FAKE_CLI_SLEEP_MS ?? 30000));
	process.exit(0);
}

/** The settings test always gets OK, so one server can test and then answer real tasks. */
function replyFor(prompt) {
	const text = /Reply with OK/.test(prompt) ? "OK" : process.env.FAKE_CLI_REPLY;
	return text.repeat(Number(process.env.FAKE_CLI_REPLY_REPEAT ?? 1));
}

async function answerDelay() {
	const ms = Number(process.env.FAKE_CLI_DELAY_MS ?? 0);
	if (ms > 0) await delay(ms);
}

function logTurn(prompt) {
	const file = process.env.FAKE_CLI_LOG;
	if (!file) return;
	appendFileSync(
		file,
		`${JSON.stringify({
			tool,
			argv: args,
			cwd: process.cwd(),
			cwdEntries: readdirSync(process.cwd()),
			prompt,
			secrets: STASHIFY_SECRETS.filter((key) => process.env[key] !== undefined),
			pid: process.pid,
			childPid,
			started,
			ended: Date.now(),
		})}\n`,
	);
}

/** Generated Pi steps for FAKE_CLI_REPLY. */
function piReplySteps(prompt) {
	return [
		{
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: replyFor(prompt) },
		},
		{ type: "agent_end" },
		{ type: "agent_settled" },
	];
}

if (args.includes("--mode") && args.includes("rpc")) {
	const piReport = {
		argv: args,
		commands: [],
		uiResponses: [],
	};
	const nextPiLine = lineQueue(createInterface({ input: process.stdin }));
	for (;;) {
		const line = await nextPiLine();
		if (line == null) break;
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			continue;
		}
		piReport.commands.push(msg);
		if (msg.type === "get_state") {
			writeJson({
				id: msg.id,
				type: "response",
				command: "get_state",
				success: true,
				data: {
					sessionId: "pi-sess-1",
					sessionFile: "/tmp/pi-sess-1.jsonl",
					model: { provider: "anthropic", id: "claude-sonnet-4" },
				},
			});
		} else if (msg.type === "get_available_models") {
			if (process.env.FAKE_CLI_SIGNED_IN === "0") {
				writeJson({
					id: msg.id,
					type: "response",
					command: "get_available_models",
					success: true,
					data: { models: [] },
				});
			} else {
				writeJson({
					id: msg.id,
					type: "response",
					command: "get_available_models",
					success: true,
					data: {
						models: [
							{
								provider: "anthropic",
								id: "claude-sonnet-4",
								name: "Claude Sonnet 4",
								reasoning: true,
							},
							{
								provider: "openai",
								id: "gpt-5-mini",
								name: "GPT-5 Mini",
								reasoning: false,
							},
						],
					},
				});
			}
		} else if (msg.type === "prompt") {
			writeJson({
				id: msg.id,
				type: "response",
				command: "prompt",
				success: true,
			});
			if (replyMode) {
				await answerDelay();
				logTurn(msg.message ?? "");
			}
			for (const step of replyMode ? piReplySteps(msg.message ?? "") : loadSteps()) {
				writeJson(step);
				if (
					step.type === "extension_ui_request" &&
					(step.method === "confirm" ||
						step.method === "select" ||
						step.method === "input" ||
						step.method === "editor")
				) {
					for (;;) {
						const respLine = await nextPiLine();
						if (respLine == null) break;
						let resp;
						try {
							resp = JSON.parse(respLine);
						} catch {
							continue;
						}
						if (resp.type === "extension_ui_response" && resp.id === step.id) {
							piReport.uiResponses.push(resp);
							break;
						}
					}
				}
			}
		}
	}
	writeReport(piReport);
	if (process.env.FAKE_CLI_STDERR) {
		console.error(process.env.FAKE_CLI_STDERR);
	}
	process.exit(Number(process.env.FAKE_CLI_EXIT ?? 0));
}

if (args.includes("app-server")) {
	const appReport = { argv: args, thread: null, turn: null, permissions: [] };
	const nextAppLine = lineQueue(createInterface({ input: process.stdin }));
	for (;;) {
		const line = await nextAppLine();
		if (line == null) break;
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			continue;
		}
		if (msg.method === "initialize") {
			process.stdout.write(
				`${JSON.stringify({ id: msg.id, result: { userAgent: "fake" } })}\n`,
			);
		} else if (msg.method === "model/list") {
			process.stdout.write(
				`${JSON.stringify({
					id: msg.id,
					result: {
						data: [
							{
								id: "gpt-6.2-sol",
								model: "gpt-6.2-sol",
								displayName: "GPT-6.2-Sol",
								description: "Fast",
								hidden: false,
								isDefault: true,
								defaultReasoningEffort: "low",
								supportedReasoningEfforts: [
									{ reasoningEffort: "low", description: "fast" },
									{ reasoningEffort: "medium", description: "mid" },
									{ reasoningEffort: "high", description: "slow" },
									{ reasoningEffort: "xhigh", description: "more" },
									{ reasoningEffort: "max", description: "most" },
									{ reasoningEffort: "ultra", description: "drop" },
								],
							},
						],
					},
				})}\n`,
			);
		} else if (
			msg.method === "thread/start" ||
			msg.method === "thread/resume"
		) {
			appReport.thread = { method: msg.method, params: msg.params };
			const started = loadSteps().find(
				(step) => step.method === "thread/started",
			);
			const id =
				msg.params?.threadId ?? started?.params?.thread?.id ?? "fake-thread";
			writeJson({ id: msg.id, result: { thread: { id } } });
		} else if (msg.method === "turn/start") {
			appReport.turn = msg.params;
			writeJson({ id: msg.id, result: { turn: { id: "turn-1" } } });
			if (replyMode) {
				const prompt = msg.params?.input?.[0]?.text ?? "";
				await answerDelay();
				logTurn(prompt);
				writeJson({
					method: "item/agentMessage/delta",
					params: { itemId: "msg-1", delta: replyFor(prompt) },
				});
				writeJson({
					method: "turn/completed",
					params: { turn: { id: "turn-1", status: "completed" } },
				});
				continue;
			}
			await playRequests(nextAppLine, appReport, (step, response) =>
				step.id !== undefined && step.method
					? response.id === step.id
						? response.result?.decision === "accept"
						: undefined
					: null,
			);
			if (Number(process.env.FAKE_CLI_EXIT ?? 0) !== 0) break;
		}
	}
	writeReport(appReport);
	if (process.env.FAKE_CLI_STDERR)
		console.error(process.env.FAKE_CLI_STDERR);
	process.exit(Number(process.env.FAKE_CLI_EXIT ?? 0));
}

if (
	(args.includes("agent") && args.includes("stdio")) ||
	args.includes("acp") ||
	args.includes("--acp") ||
	process.env.FAKE_CLI_ACP === "1"
) {
	await runAcp();
}

const sleep = Number(process.env.FAKE_CLI_SLEEP_MS ?? 0);
if (sleep > 0) {
	await delay(sleep);
}

if (replyMode && tool === "claude") {
	// Claude stream-json: read the user message, answer it, stay up until stdin closes.
	const next = lineQueue(createInterface({ input: process.stdin }));
	for (;;) {
		const line = await next();
		if (line == null) break;
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			continue;
		}
		if (msg.type !== "user") continue;
		const prompt = String(msg.message?.content ?? "");
		await answerDelay();
		logTurn(prompt);
		const text = replyFor(prompt);
		writeJson({ type: "system", subtype: "init", session_id: "fake-claude-session" });
		writeJson({
			type: "stream_event",
			event: {
				type: "content_block_delta",
				delta: { type: "text_delta", text },
			},
		});
		writeJson({
			type: "result",
			subtype: "success",
			is_error: false,
			result: text,
			session_id: "fake-claude-session",
		});
	}
	process.exit(0);
}
const fixture = process.env.FAKE_CLI_FIXTURE;
if (fixture) {
	const transcript = readFileSync(fixture, "utf8");
	const lineDelay = Number(process.env.FAKE_CLI_LINE_DELAY_MS ?? 0);
	if (/"control_request"|"\$write"/.test(transcript)) {
		// Claude stream-json: answer each permission ask from stdin before going on.
		const report = { argv: args, permissions: [], responses: [] };
		const next = lineQueue(createInterface({ input: process.stdin }));
		await playRequests(next, report, (step, response) =>
			step.type === "control_request"
				? response.type === "control_response" &&
					response.response?.request_id === step.request_id
					? response.response.response?.behavior === "allow"
					: undefined
				: null,
		);
		// Like the real CLI, stay up until the adapter closes stdin.
		while ((await next()) != null);
		writeReport(report);
	} else if (lineDelay > 0) {
		for (const [index, line] of transcript.split(/(?<=\n)/).entries()) {
			if (index > 0) {
				await delay(lineDelay);
			}
			process.stdout.write(line);
		}
	} else {
		process.stdout.write(transcript);
	}
}

if (process.env.FAKE_CLI_STDERR) {
	console.error(process.env.FAKE_CLI_STDERR);
}

process.exitCode = Number(process.env.FAKE_CLI_EXIT ?? 0);

function writeJson(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

function loadSteps() {
	const fixture = process.env.FAKE_CLI_FIXTURE;
	if (!fixture) {
		return [];
	}
	return readFileSync(fixture, "utf8")
		.split(/\r?\n/)
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line));
}

function sessionIdOf(steps) {
	const named = steps.find((step) => step.acp === "session" && step.sessionId);
	return named?.sessionId ?? "01a1f2bb-797a-7993-9447-cefa541008c2";
}

function rejected(response) {
	const outcome = response?.result?.outcome;
	if (!outcome || outcome.outcome === "cancelled") {
		return true;
	}
	const id = String(outcome.optionId ?? "");
	return id.includes("reject") || id.includes("deny");
}

function lineQueue(rl) {
	const buffered = [];
	let waiting = null;
	let ended = false;
	void (async () => {
		for await (const line of rl) {
			if (waiting) {
				const resolve = waiting;
				waiting = null;
				resolve(line);
			} else {
				buffered.push(line);
			}
		}
		ended = true;
		waiting?.();
		waiting = null;
	})();
	return async () => {
		for (;;) {
			if (buffered.length > 0) {
				return buffered.shift();
			}
			if (ended) {
				return null;
			}
			const line = await new Promise((resolve) => {
				if (buffered.length > 0 || ended) {
					resolve(null);
					return;
				}
				waiting = resolve;
			});
			if (line) {
				return line;
			}
		}
	};
}

async function playSteps(promptId, nextLine, steps, report, mcpServers) {
	const version = Number(process.env.FAKE_CLI_ACP_VERSION ?? 1);
	const finish = (stopReason) => {
		if (version === 2) {
			writeJson({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId: "s",
					update: {
						sessionUpdate: "state_update",
						state: "idle",
						stopReason,
					},
				},
			});
			return;
		}
		writeJson({
			jsonrpc: "2.0",
			id: promptId,
			result: { stopReason },
		});
	};
	const lineDelay = Number(process.env.FAKE_CLI_LINE_DELAY_MS ?? 0);
	let gate = null;
	let updates = 0;
	for (const step of steps) {
		if (step.if && step.if !== gate) {
			continue;
		}
		if (step.$write) {
			writeFileSync(join(process.cwd(), step.$write), "written by fake\n");
			continue;
		}
		if (step.acp === "update") {
			if (updates > 0 && lineDelay > 0) {
				await delay(lineDelay);
			}
			updates += 1;
			writeJson({
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId: "s", update: step.update },
			});
		} else if (step.acp === "permission") {
			if (
				step.requiresMcp &&
				!mcpServers.some((server) => server?.name === step.requiresMcp)
			) {
				continue;
			}
			const toolCall = step.params?.toolCall;
			const params =
				version === 2 && toolCall
					? {
							...step.params,
							toolCall: undefined,
							title:
								step.params.title ?? toolCall.title ?? "Approve tool call?",
							subject: { type: "tool_call", toolCall },
						}
					: step.params;
			writeJson({
				jsonrpc: "2.0",
				id: step.id ?? "perm-1",
				method: "session/request_permission",
				params,
			});
			const line = await nextLine();
			const response = line ? JSON.parse(line) : null;
			report.permission = response;
			gate = rejected(response) ? "reject" : "allow";
		} else if (step.acp === "request") {
			// Any other agent-to-client request; an "accepted" outcome opens the allow gate.
			writeJson({
				jsonrpc: "2.0",
				id: step.id,
				method: step.method,
				params: step.params,
			});
			const line = await nextLine();
			const response = line ? JSON.parse(line) : null;
			report.requests = [...(report.requests ?? []), response];
			gate = response?.result?.outcome === "accepted" ? "allow" : "reject";
		} else if (step.acp === "result") {
			finish(step.stopReason);
			return;
		} else if (step.acp === "crash") {
			if (process.env.FAKE_CLI_STDERR) {
				console.error(process.env.FAKE_CLI_STDERR);
			}
			writeReport(report);
			process.exit(Number(process.env.FAKE_CLI_EXIT ?? 2));
		}
	}
	finish("end_turn");
}

/**
 * Replays fixture steps. `answer(step, response)` returns null when the step
 * needs no reply, undefined while a stdin line is not its reply, or whether the
 * reply allowed it. Steps with "if" run only after a matching decision, and
 * {"$write": name} creates that file in the working directory, like a real tool.
 */
async function playRequests(nextLine, report, answer) {
	const lineDelay = Number(process.env.FAKE_CLI_LINE_DELAY_MS ?? 0);
	let gate = null;
	let written = 0;
	for (const raw of loadSteps()) {
		const { if: when, ...step } = raw;
		if (when && when !== gate) continue;
		if (step.$write) {
			writeFileSync(join(process.cwd(), step.$write), "written by fake\n");
			continue;
		}
		if (written++ > 0 && lineDelay > 0) await delay(lineDelay);
		writeJson(step);
		if (answer(step, {}) === null) continue;
		for (;;) {
			const line = await nextLine();
			if (line == null) return;
			const response = JSON.parse(line);
			const allowed = answer(step, response);
			if (allowed === undefined || allowed === null) continue;
			report.permissions.push(allowed ? "allow" : "deny");
			report.responses?.push(response);
			gate = allowed ? "allow" : "reject";
			break;
		}
	}
}

function writeReport(report) {
	const path = process.env.FAKE_CLI_REPORT;
	if (!path) {
		return;
	}
	writeFileSync(path, JSON.stringify(report));
}

async function runAcp() {
	const steps = loadSteps();
	const createdId = sessionIdOf(steps);
	const grokHome = process.env.GROK_HOME ?? "";
	const home = process.env.HOME ?? "";
	const report = {
		argv: args,
		home,
		grokHome,
		methods: [],
		session: null,
		permission: null,
		hostAllow: [
			join(home, ".claude", "settings.local.json"),
			process.env.GROK_CONFIG_PATH,
		].some(
			(path) =>
				path &&
				existsSync(path) &&
				readFileSync(path, "utf8").includes("HOST_CLAUDE_ALLOW"),
		),
		authSource: (() => {
			const path = join(grokHome, "auth.json");
			if (!existsSync(path)) return null;
			try {
				return readlinkSync(path);
			} catch {
				return path;
			}
		})(),
	};
	const acpVersion = Number(process.env.FAKE_CLI_ACP_VERSION ?? 1);
	const rl = createInterface({ input: process.stdin });
	const nextLine = lineQueue(rl);
	try {
		for (;;) {
			const line = await nextLine();
			if (line == null) {
				break;
			}
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				continue;
			}
			if (typeof msg.method === "string") {
				report.methods.push(msg.method);
			}
			if (msg.method === "initialize") {
				const version = acpVersion;
				const session =
					process.env.FAKE_CLI_ACP_SYSTEM_PROMPT === "1"
						? { systemPrompt: {} }
						: undefined;
				writeJson({
					jsonrpc: "2.0",
					id: msg.id,
					result:
						version === 2
							? {
									protocolVersion: 2,
									capabilities: {
										session: {
											...session,
											mcp: {
												stdio:
													process.env.FAKE_CLI_ACP_MCP === "0"
														? undefined
														: {},
												http:
													process.env.FAKE_CLI_ACP_HTTP === "0" ||
													process.env.FAKE_CLI_ACP_MCP === "0"
														? undefined
														: {},
											},
										},
									},
									authMethods: [],
								}
							: {
									protocolVersion: 1,
									agentCapabilities: {
										loadSession: process.env.FAKE_CLI_LOAD_SESSION !== "0",
										sessionCapabilities:
											process.env.FAKE_CLI_ACP_RESUME === "1"
												? { resume: {} }
												: undefined,
										mcpCapabilities: {
											http: process.env.FAKE_CLI_ACP_HTTP !== "0",
										},
										session,
									},
								},
				});
			} else if (msg.method === "session/set_config_option") {
				report.config ??= [];
				report.config.push(msg.params);
				writeJson({ jsonrpc: "2.0", id: msg.id, result: {} });
			} else if (
				msg.method === "session/new" ||
				msg.method === "session/load" ||
				msg.method === "session/resume"
			) {
				report.session = msg.params ?? null;
				if (
					msg.method === "session/new" &&
					process.env.FAKE_CLI_SIGNED_IN === "0"
				) {
					writeJson({
						jsonrpc: "2.0",
						id: msg.id,
						error: {
							code: -32000,
							message: "Authentication required: API key missing",
						},
					});
					continue;
				}
				const sessionId =
					msg.method === "session/new" ? createdId : msg.params?.sessionId;
				writeJson({
					jsonrpc: "2.0",
					id: msg.id,
					result:
						msg.method === "session/new"
							? {
									sessionId,
									...(process.env.FAKE_CLI_ACP_CONFIG === "1"
										? {
												configOptions: [
													{
														configId: "model",
														category: "model",
														currentValue: "fake-fast",
														options: [
															{ value: "fake-fast", name: "Fast" },
															{ value: "fake-smart", name: "Smart" },
														],
													},
													{
														configId: "thought_level",
														category: "thought_level",
														currentValue: "low",
														options: [
															{ value: "low" },
															{ value: "medium" },
															{ value: "high" },
														],
													},
													{
														configId: "autonomy_level",
														category: "mode",
														currentValue: "auto-high",
														options: [
															{ value: "normal" },
															{ value: "spec" },
															{ value: "auto-low" },
															{ value: "auto-medium" },
															{ value: "auto-high" },
														],
													},
												],
											}
										: {}),
								}
							: {},
				});
			} else if (msg.method === "session/prompt") {
				if (acpVersion === 2) {
					writeJson({
						jsonrpc: "2.0",
						id: msg.id,
						result: { messageId: "user-message" },
					});
				}
				const prompt = msg.params?.prompt?.[0]?.text ?? "";
				if (replyMode) {
					await answerDelay();
					logTurn(prompt);
				}
				await playSteps(
					msg.id,
					nextLine,
					replyMode
						? [
								{
									acp: "update",
									update: {
										sessionUpdate: "agent_message_chunk",
										content: { type: "text", text: replyFor(prompt) },
									},
								},
								{ acp: "result", stopReason: "end_turn" },
							]
						: steps,
					report,
					Array.isArray(report.session?.mcpServers)
						? report.session.mcpServers
						: [],
				);
				break;
			} else if (msg.method === "session/cancel") {
				break;
			}
		}
	} finally {
		writeReport(report);
		rl.close();
	}
	if (process.env.FAKE_CLI_STDERR) {
		console.error(process.env.FAKE_CLI_STDERR);
	}
	process.exit(Number(process.env.FAKE_CLI_EXIT ?? 0));
}
