// Plush's harness adapter tests (packages/harness/test/adapters.test.ts, Apache-2.0), trimmed to
// the adapters Stashify keeps and to what they still do here: no sandbox, MCP endpoints or
// sign-in copying. Each CLI is played by fake-cli.mjs replaying a recorded transcript.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
	HarnessBot,
	PermissionDecision,
	TurnEvent,
	TurnInput,
} from "../../server/ai/harness";
import {
	acpAdapter,
	builtInAcpProviderSpecs,
	claudeAdapter,
	codexAdapter,
	createAdapters,
	customAcpAdapter,
	grokAdapter,
	harnessEntries,
} from "../../server/ai/harness";

const fakeBin = join(__dirname, "fake-cli.mjs");
const fixtures = join(__dirname, "fixtures");

const FORBIDDEN = [
	"--dangerously-skip-permissions",
	"bypassPermissions",
	"acceptEdits",
	"--allowedTools",
	"--allowed-tools",
	"--dangerously-bypass-approvals-and-sandbox",
	"--full-auto",
	"danger-full-access",
	"--always-approve",
	"--trust",
	"--approve-mcps",
];

const envKeys = [
	"FAKE_CLI_ARGV_FILE",
	"FAKE_CLI_FIXTURE",
	"FAKE_CLI_SLEEP_MS",
	"FAKE_CLI_LINE_DELAY_MS",
	"FAKE_CLI_STDERR",
	"FAKE_CLI_EXIT",
	"FAKE_CLI_VERSION",
	"FAKE_CLI_SIGNED_IN",
	"FAKE_CLI_AUTH_TEXT",
	"FAKE_CLI_REPORT",
	"FAKE_CLI_ENV_FILE",
	"FAKE_CLI_LOAD_SESSION",
	"FAKE_CLI_ACP",
	"FAKE_CLI_ACP_CONFIG",
	"FAKE_CLI_ACP_SYSTEM_PROMPT",
	"FAKE_CLI_ACP_VERSION",
	"FAKE_CLI_ACP_HTTP",
	"FAKE_CLI_ACP_RESUME",
	"FAKE_CLI_ACP_MCP",
	"ACP_COMMAND",
	"ACP_ARGS",
	"ACP_NAME",
] as const;

afterEach(() => {
	for (const key of envKeys) {
		delete process.env[key];
	}
});

function bot(over: Partial<HarnessBot> = {}): HarnessBot {
	return {
		id: "b1",
		instructions: "Be brief.",
		model: "sonnet",
		effort: "low",
		...over,
	};
}

function turn(over: Partial<TurnInput> & Pick<TurnInput, "bot">): TurnInput {
	const root = mkdtempSync(join(tmpdir(), "stashify-harness-"));
	const cwd = join(root, "workspace");
	mkdirSync(cwd);
	return {
		prompt: "Reply with exactly: ok",
		sessionId: null,
		cwd,
		signal: new AbortController().signal,
		...over,
	};
}

async function collect(iter: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
	const events: TurnEvent[] = [];
	for await (const event of iter) {
		events.push(event);
	}
	return events;
}

function reportDir(prefix: string): { argv: string; report: string } {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const argv = join(dir, "argv.json");
	const report = join(dir, "report.json");
	process.env.FAKE_CLI_ARGV_FILE = argv;
	process.env.FAKE_CLI_REPORT = report;
	return { argv, report };
}

describe("createAdapters", () => {
	it("returns every supported harness", () => {
		expect(createAdapters().map((adapter) => adapter.id)).toEqual([
			"claude",
			"codex",
			"grok",
			"opencode",
			"cursor",
			"cline",
			"kimi",
			"copilot",
			"qwen",
			"hermes",
			"mistral",
			"gemini",
			"deepseek",
			"droid",
			"pi",
			"acp",
		]);
	});

	it("gives each a plain-text name, a command and a sign-in step, with command overrides", () => {
		const entries = harnessEntries({ bins: { claude: "/opt/x/claude-2", gemini: "gem" } });
		const byId = Object.fromEntries(entries.map((entry) => [entry.id, entry]));
		expect(byId.claude).toMatchObject({ name: "Claude Code", bin: "/opt/x/claude-2" });
		expect(byId.gemini).toMatchObject({ name: "Gemini CLI", bin: "gem" });
		expect(byId.codex.signIn).toMatch(/codex login/);
		for (const entry of entries) {
			expect(entry.name.length).toBeGreaterThan(0);
			expect(entry.signIn).toMatch(/terminal on the server/);
		}
	});
});

describe("detect", () => {
	it("never throws when the binary is missing", async () => {
		const harness = await claudeAdapter({
			bin: "/no/such/stashify-harness-cli",
		}).detect();
		expect(harness.installed).toBe(false);
		expect(harness.version).toBeNull();
		expect(harness.problem).toBe("Claude Code is not installed.");
	});

	it("reads Claude version, auth and documented models from the fake CLI", async () => {
		process.env.FAKE_CLI_VERSION = "2.1.328 (Claude Code)";
		const harness = await claudeAdapter({ bin: fakeBin }).detect();
		expect(harness.installed).toBe(true);
		expect(harness.version).toBe("2.1.328");
		expect(harness.signedIn).toBe(true);
		expect(harness.problem).toBeNull();
		expect(harness.models.map((model) => model.id)).toEqual([
			"opus",
			"sonnet",
			"haiku",
		]);
		expect(harness.models[0]?.efforts).toEqual([
			"low",
			"medium",
			"high",
			"xhigh",
			"max",
		]);
	});

	it("reads Codex models from app-server model/list and drops unknown efforts", async () => {
		process.env.FAKE_CLI_VERSION = "codex-cli 0.170.0";
		const harness = await codexAdapter({ bin: fakeBin }).detect();
		expect(harness.installed).toBe(true);
		expect(harness.signedIn).toBe(true);
		expect(harness.models).toEqual([
			{
				id: "gpt-6.2-sol",
				label: "GPT-6.2-Sol",
				efforts: ["low", "medium", "high", "xhigh", "max"],
				isDefault: true,
			},
		]);
	});

	it("reads Grok models from grok models", async () => {
		process.env.FAKE_CLI_VERSION = "grok 1.0.89";
		const harness = await grokAdapter({ bin: fakeBin }).detect();
		expect(harness.installed).toBe(true);
		expect(harness.signedIn).toBe(true);
		expect(
			harness.models.some(
				(model) => model.id === "grok-4.7" && model.isDefault,
			),
		).toBe(true);
		expect(harness.models.some((model) => model.id === "grok-4.6")).toBe(true);
	});

	it("reports a Claude CLI that prints plain-text Not logged in as signed out", async () => {
		process.env.FAKE_CLI_VERSION = "2.1.328 (Claude Code)";
		process.env.FAKE_CLI_AUTH_TEXT = "Not logged in";
		const harness = await claudeAdapter({ bin: fakeBin }).detect();
		expect(harness.signedIn).toBe(false);
		expect(harness.problem).toBe("Claude Code is not signed in.");
	});

	it("reports a signed-out Codex CLI as unusable", async () => {
		process.env.FAKE_CLI_VERSION = "codex-cli 0.170.0";
		process.env.FAKE_CLI_SIGNED_IN = "0";
		const harness = await codexAdapter({ bin: fakeBin }).detect();
		expect(harness.signedIn).toBe(false);
		expect(harness.problem).toBe("Codex is not signed in.");
	});

	it("reports a signed-out Grok CLI as unusable", async () => {
		process.env.FAKE_CLI_VERSION = "grok 1.0.89";
		process.env.FAKE_CLI_SIGNED_IN = "0";
		const harness = await grokAdapter({ bin: fakeBin }).detect();
		expect(harness.signedIn).toBe(false);
		expect(harness.problem).toBe("Grok is not signed in.");
	});

	it("runs detection with the environment it was given", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "stashify-env-")), "env.json");
		const env = { ...process.env, FAKE_CLI_ENV_FILE: file, SESSION_SECRET: undefined };
		await claudeAdapter({ bin: fakeBin, env: { ...env, HOME: "/home/fixture" } }).detect();
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ home: "/home/fixture", secrets: [] });
	});
});

describe("parsers", () => {
	it("parses Claude stream-json into session, deltas and done", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "claude-turn.jsonl");
		const events = await collect(
			claudeAdapter({ bin: fakeBin }).runTurn(turn({ bot: bot() })),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "bea58cef-5eee-4125-904e-f26c36db6505" },
			{ type: "text.delta", text: "ok" },
			{ type: "text.done", text: "ok" },
			{ type: "done" },
		]);
	});

	it("parses a resumed Claude turn", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "claude-resume.jsonl");
		const events = await collect(
			claudeAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot(),
					sessionId: "bea58cef-5eee-4125-904e-f26c36db6505",
					prompt: "Reply with exactly: ok2",
				}),
			),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "bea58cef-5eee-4125-904e-f26c36db6505" },
			{ type: "text.delta", text: "ok2" },
			{ type: "text.done", text: "ok2" },
			{ type: "done" },
		]);
	});

	it("parses Codex app-server JSONL", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-turn.jsonl");
		const events = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "gpt-6.2-sol" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "01a1f2bb-1730-7483-8275-a483ff701961" },
			{ type: "text.delta", text: "ok" },
			{ type: "text.done", text: "ok" },
			{ type: "done" },
		]);
	});

	it.each(["claude-multi.jsonl", "claude-multi-final.jsonl"])(
		"keeps every Claude assistant message from %s",
		async (fixture) => {
			process.env.FAKE_CLI_FIXTURE = join(fixtures, fixture);
			const events = await collect(
				claudeAdapter({ bin: fakeBin }).runTurn(turn({ bot: bot() })),
			);
			const streamed = events
				.map((e) => (e.type === "text.delta" ? e.text : ""))
				.join("");
			const expected = "Let me check the file.\n\nThe answer is X";
			expect(streamed).toBe(expected);
			expect(events).toContainEqual({ type: "text.done", text: expected });
		},
	);

	it("keeps every Codex agent message in streamed and final text", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-multi.jsonl");
		const events = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "gpt-6.2-sol" }) }),
			),
		);
		const streamed = events
			.map((e) => (e.type === "text.delta" ? e.text : ""))
			.join("");
		const expected = "I'll check the files.\n\nThe answer is X";
		expect(streamed).toBe(expected);
		expect(events).toContainEqual({ type: "text.done", text: expected });
	});

	it("parses a resumed Codex turn", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-resume.jsonl");
		const events = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot({ model: "gpt-6.2-sol" }),
					sessionId: "01a1f2bb-1730-7483-8275-a483ff701961",
					prompt: "Reply with exactly: ok2",
				}),
			),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "01a1f2bb-1730-7483-8275-a483ff701961" },
			{ type: "text.delta", text: "ok2" },
			{ type: "text.done", text: "ok2" },
			{ type: "done" },
		]);
	});

	it("runs a Grok ACP turn", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-turn.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "grok-4.7" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "text.delta", id: "agent", text: "ok" },
			{ type: "text.done", text: "ok" },
			{ type: "done" },
		]);
	});

	it("parses a resumed Grok turn", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-resume.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot({ model: "grok-4.7" }),
					sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2",
					prompt: "Reply with exactly: ok2",
				}),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "text.delta", id: "agent", text: "ok" },
			{ type: "text.delta", id: "agent", text: "2" },
			{ type: "text.done", text: "ok2" },
			{ type: "done" },
		]);
	});
});

describe("argv", () => {
	it("builds restrictive argv for each adapter and never passes approval-widening flags", async () => {
		const cases = [
			{
				name: "claude",
				adapter: claudeAdapter({ bin: fakeBin }),
				bot: bot({ model: "haiku", effort: "low" }),
				sessionId: "sid-claude",
			},
			{
				name: "codex",
				adapter: codexAdapter({ bin: fakeBin }),
				bot: bot({ model: "gpt-6.2-sol", effort: "low" }),
				sessionId: "sid-codex",
			},
			{
				name: "grok",
				adapter: grokAdapter({ bin: fakeBin }),
				bot: bot({
					model: "grok-4.7",
					effort: "low",
					instructions: "- Be brief.",
				}),
				sessionId: "sid-grok",
			},
		] as const;

		for (const item of cases) {
			const files = reportDir("stashify-argv-");
			process.env.FAKE_CLI_FIXTURE = join(fixtures, `${item.name}-turn.jsonl`);
			await collect(
				item.adapter.runTurn(
					turn({
						bot: item.bot,
						sessionId: item.sessionId,
						prompt: "- milk\n- eggs",
					}),
				),
			);
			const argv = JSON.parse(readFileSync(files.argv, "utf8")) as string[];
			const joined = argv.join(" ");
			for (const flag of FORBIDDEN) {
				expect(
					joined,
					`${item.name} argv contained ${flag}: ${joined}`,
				).not.toContain(flag);
			}
			if (item.name === "claude") {
				expect(argv).toContain("--permission-mode");
				expect(argv).toContain("default");
				expect(argv).toContain("--permission-prompt-tool");
				expect(argv).toContain("stdio");
				expect(argv).toContain("--input-format");
				expect(argv).not.toContain("- milk\n- eggs");
				expect(argv).toContain("--resume");
				expect(argv).toContain("sid-claude");
				expect(argv).toContain("--append-system-prompt");
				expect(argv).toContain("Be brief.");
				expect(argv).toContain("--effort");
				expect(argv).toContain("low");
				expect(argv).toContain("--strict-mcp-config");
				expect(
					JSON.parse(argv[argv.indexOf("--mcp-config") + 1] ?? ""),
				).toEqual({ mcpServers: {} });
				expect(
					argv[argv.indexOf("--disallowedTools") + 1]?.split(","),
				).toContain("mcp__*");
			}
			if (item.name === "codex") {
				expect(argv).toEqual(["app-server"]);
				const report = JSON.parse(readFileSync(files.report, "utf8")) as {
					thread: { method: string; params: Record<string, unknown> };
					turn: Record<string, unknown>;
				};
				expect(report.thread.method).toBe("thread/resume");
				expect(report.thread.params).toMatchObject({
					threadId: "sid-codex",
					approvalPolicy: "untrusted",
					sandbox: "workspace-write",
					model: "gpt-6.2-sol",
					developerInstructions: "Be brief.",
				});
				expect(report.turn).toMatchObject({
					threadId: "sid-codex",
					effort: "low",
					input: [{ type: "text", text: "- milk\n- eggs" }],
				});
			}
			if (item.name === "grok") {
				expect(argv).toContain("agent");
				expect(argv).toContain("stdio");
				expect(argv).toContain("--no-leader");
				expect(argv).toContain("--deny");
				expect(argv).toContain("--model");
				expect(argv).toContain("grok-4.7");
				expect(argv).toContain("--reasoning-effort");
				expect(argv).toContain("low");
				expect(argv).toContain("--rules");
				expect(argv).toContain("- Be brief.");
				expect(argv.join(" ")).not.toContain("--single");
				const report = JSON.parse(readFileSync(files.report, "utf8")) as {
					methods: string[];
					session: { sessionId: string; cwd: string; mcpServers: unknown[] };
				};
				expect(report.methods).toContain("session/load");
				expect(report.methods).not.toContain("session/new");
				expect(report.session.sessionId).toBe("sid-grok");
				expect(report.session.mcpServers).toEqual([]);
				expect(report.session.cwd.endsWith(`${sep}workspace`)).toBe(true);
			}
		}
	});

	it("asks Claude not to keep an ephemeral session on disk", async () => {
		const files = reportDir("stashify-ephemeral-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "claude-turn.jsonl");
		await collect(
			claudeAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot(), ephemeral: true }),
			),
		);
		expect(JSON.parse(readFileSync(files.argv, "utf8"))).toContain(
			"--no-session-persistence",
		);
	});
});

describe("text-only turns", () => {
	const cases = [
		{
			name: "claude",
			adapter: () => claudeAdapter({ bin: fakeBin }),
			disable: ["--tools", ""],
		},
		{
			name: "codex",
			adapter: () => codexAdapter({ bin: fakeBin }),
			disable: [
				"-c",
				"features.shell_tool=false",
				"-c",
				"features.unified_exec=false",
			],
		},
		{
			name: "grok",
			adapter: () => grokAdapter({ bin: fakeBin }),
			disable: ["--tools", ""],
		},
	] as const;

	async function argvOf(
		item: (typeof cases)[number],
		textOnly: boolean,
	): Promise<string[]> {
		const files = reportDir("stashify-textonly-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, `${item.name}-turn.jsonl`);
		await collect(item.adapter().runTurn(turn({ bot: bot(), textOnly })));
		return JSON.parse(readFileSync(files.argv, "utf8")) as string[];
	}

	it("removes every tool from a text-only turn only, on each adapter", async () => {
		for (const item of cases) {
			const textOnlyArgv = await argvOf(item, true);
			const toolArgv = await argvOf(item, false);
			const sequence = item.disable;
			expect(
				textOnlyArgv.some((_, index) =>
					sequence.every(
						(part, offset) => textOnlyArgv[index + offset] === part,
					),
				),
				`${item.name} text-only argv: ${textOnlyArgv.join(" ")}`,
			).toBe(true);
			expect(
				toolArgv.some((_, index) =>
					sequence.every((part, offset) => toolArgv[index + offset] === part),
				),
				`${item.name} normal argv: ${toolArgv.join(" ")}`,
			).toBe(false);
		}
	});

	it("runs a text-only Codex thread read-only", async () => {
		const files = reportDir("stashify-textonly-codex-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-turn.jsonl");
		await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot(), textOnly: true }),
			),
		);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(report.thread.params.sandbox).toBe("read-only");
	});
});

describe("transcript scenarios", () => {
	it.each([
		{
			adapter: claudeAdapter({ bin: fakeBin }),
			model: "haiku",
			expected: [
				{ type: "session", sessionId: "11111111-1111-4111-8111-111111111111" },
				{ type: "text.delta", text: "I'll try. " },
				{
					type: "tool.started",
					id: "toolu_1",
					name: "Bash",
					detail: "touch marker.txt",
				},
				{
					type: "tool.finished",
					id: "toolu_1",
					status: "error",
				},
				{ type: "text.delta", text: "\n\nPermission denied." },
				{ type: "text.done", text: "I'll try. \n\nPermission denied." },
				{ type: "done" },
			],
		},
		{
			adapter: codexAdapter({ bin: fakeBin }),
			model: "gpt-6.2-sol",
			expected: [
				{ type: "session", sessionId: "22222222-2222-4222-8222-222222222222" },
				{ type: "text.delta", text: "I'll try. " },
				{
					type: "tool.started",
					id: "item_1",
					name: "command_execution",
				},
				{
					type: "tool.finished",
					id: "item_1",
					name: "command_execution",
					status: "error",
				},
				{ type: "text.delta", text: "\n\nPermission denied." },
				{ type: "text.done", text: "I'll try. \n\nPermission denied." },
				{ type: "done" },
			],
		},
		{
			adapter: grokAdapter({ bin: fakeBin }),
			model: "grok-4.7",
			expected: [
				{ type: "text.revisable" },
				{ type: "session", sessionId: "33333333-3333-4333-8333-333333333333" },
				{ type: "text.delta", id: "agent", text: "I'll try. " },
				{ type: "text.delta", id: "agent", text: "Permission denied." },
				{ type: "text.done", text: "I'll try. Permission denied." },
				{ type: "done" },
			],
		},
	])(
		"replays a slow $adapter.id turn with a denied tool attempt",
		async ({ adapter, model, expected }) => {
			process.env.FAKE_CLI_FIXTURE = join(
				fixtures,
				`${adapter.id}-denied.jsonl`,
			);
			process.env.FAKE_CLI_LINE_DELAY_MS = "80";
			const events: TurnEvent[] = [];
			const deltaTimes: number[] = [];
			for await (const event of adapter.runTurn(
				turn({ bot: bot({ model }), prompt: "Create a marker file." }),
			)) {
				events.push(event);
				if (event.type === "text.delta") {
					deltaTimes.push(performance.now());
				}
			}
			expect(events).toEqual(expected);
			expect(deltaTimes[1]).toBeGreaterThan((deltaTimes[0] ?? Infinity) + 40);
		},
	);

	it("aborts a stalled stream after the first delta", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-denied.jsonl");
		process.env.FAKE_CLI_LINE_DELAY_MS = "10000";
		const controller = new AbortController();
		const events: TurnEvent[] = [];
		for await (const event of grokAdapter({ bin: fakeBin }).runTurn(
			turn({ bot: bot(), signal: controller.signal }),
		)) {
			events.push(event);
			if (event.type === "text.delta") {
				controller.abort();
			}
		}
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "33333333-3333-4333-8333-333333333333" },
			{ type: "text.delta", id: "agent", text: "I'll try. " },
		]);
	});

	it("preserves partial output before reporting a crash with the last stderr line", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-crash.jsonl");
		process.env.FAKE_CLI_EXIT = "2";
		process.env.FAKE_CLI_STDERR = "noise\nboom on the last line";
		const events = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "gpt-6.2-sol" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "44444444-4444-4444-8444-444444444444" },
			{ type: "text.delta", text: "Still working." },
			{ type: "error", message: "boom on the last line" },
		]);
	});

	it("treats any nonzero Codex exit code as a failed tool and omits command output", async () => {
		const command = `cmd-${"c".repeat(240)}`;
		const output = `secret-${"z".repeat(80)}`;
		const fixture = join(
			mkdtempSync(join(tmpdir(), "stashify-exit-")),
			"codex.jsonl",
		);
		writeFileSync(
			fixture,
			`${[
				JSON.stringify({
					method: "thread/started",
					params: { thread: { id: "22222222-2222-4222-8222-222222222222" } },
				}),
				JSON.stringify({
					method: "item/completed",
					params: {
						item: {
							id: "bad",
							type: "commandExecution",
							command,
							aggregatedOutput: output,
							exitCode: 2,
							status: "completed",
						},
					},
				}),
				JSON.stringify({
					method: "item/completed",
					params: {
						item: {
							id: "good",
							type: "commandExecution",
							command: "true",
							aggregatedOutput: output,
							exitCode: 0,
							status: "completed",
						},
					},
				}),
				JSON.stringify({
					method: "turn/completed",
					params: { turn: { id: "turn-1", status: "completed" } },
				}),
			].join("\n")}\n`,
		);
		process.env.FAKE_CLI_FIXTURE = fixture;
		const events = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "gpt-6.2-sol" }) }),
			),
		);
		expect(
			events.filter(
				(event) =>
					event.type === "tool.started" || event.type === "tool.finished",
			),
		).toEqual([
			{
				type: "tool.finished",
				id: "bad",
				name: "command_execution",
				status: "error",
			},
			{
				type: "tool.finished",
				id: "good",
				name: "command_execution",
				status: "done",
			},
		]);
		expect(JSON.stringify(events)).not.toContain(output);
	});
});

const PERMISSION = {
	kind: "delete",
	title: "Delete the database",
	toolName: "bash",
	input: { command: "rm -rf /tmp/plush-marker" },
};

function optionId(report: {
	permission: {
		result?: { outcome?: { optionId?: string; outcome?: string } };
	} | null;
}): string {
	return (
		report.permission?.result?.outcome?.optionId ??
		report.permission?.result?.outcome?.outcome ??
		""
	);
}

describe("grok ACP permissions", () => {
	it("rejects a permission request when nobody answers, and that cancels the turn", async () => {
		const files = reportDir("stashify-perm-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-permission.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "grok-4.7" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "permission.request", ...PERMISSION },
			{
				type: "cancelled",
				message: "Permission rejected. Grok cancelled the turn.",
			},
		]);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(optionId(report)).toBe("reject-once");
	});

	it("allows one permission request when the caller says allow-once", async () => {
		const files = reportDir("stashify-perm-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-permission.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot({ model: "grok-4.7" }),
					decide: async (): Promise<PermissionDecision> => "allow-once",
				}),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "permission.request", ...PERMISSION },
			{ type: "text.delta", id: "agent", text: "ran" },
			{ type: "text.done", text: "ran" },
			{ type: "done" },
		]);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(optionId(report)).toBe("allow-once");
	});

	it("approves only this call even when the caller says always-allow", async () => {
		const files = reportDir("stashify-perm-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-permission.jsonl");
		await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot({ model: "grok-4.7" }),
					decide: () => "always-allow",
				}),
			),
		);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(optionId(report)).toBe("allow-once");
	});

	it("keeps partial text when Grok crashes", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-crash.jsonl");
		process.env.FAKE_CLI_EXIT = "2";
		process.env.FAKE_CLI_STDERR = "noise\nboom on the last line";
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "grok-4.7" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "44444444-4444-4444-8444-444444444444" },
			{ type: "text.delta", id: "agent", text: "Still working." },
			{ type: "error", message: "boom on the last line" },
		]);
	});

	it("reports that resume is unavailable when the agent cannot load a session", async () => {
		process.env.FAKE_CLI_LOAD_SESSION = "0";
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-turn.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "grok-4.7" }), sessionId: "sid-missing" }),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{
				type: "error",
				message: "This Grok does not support session resume.",
			},
		]);
	});

	it("starts a new paragraph for text after a tool call", async () => {
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-narration.jsonl");
		const events = await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot({ model: "grok-4.7" }) }),
			),
		);
		expect(events).toContainEqual({
			type: "text.done",
			text: "I'll check memory.\n\n1. Fernwood\n2. TEALWOOD",
		});
		const streamed = events
			.flatMap((event) => (event.type === "text.delta" ? [event.text] : []))
			.join("");
		expect(streamed).toBe("I'll check memory.\n\n1. Fernwood\n2. TEALWOOD");
	});

	it("refuses a workspace that supplies MCP config", async () => {
		const input = turn({ bot: bot() });
		writeFileSync(join(input.cwd, ".mcp.json"), '{"mcpServers":{}}');
		const events = await collect(grokAdapter({ bin: fakeBin }).runTurn(input));
		expect(events).toEqual([
			{
				type: "error",
				message: `Grok workspace contains unmanaged configuration: .mcp.json in ${realpathSync(input.cwd)}. Move or delete it, then try again. Stashify gives Grok its settings itself.`,
			},
		]);
	});

	it("leaves Grok's sign-in where Grok keeps it: same HOME, nothing linked, copied or written", async () => {
		const root = mkdtempSync(join(tmpdir(), "stashify-host-"));
		const host = join(root, "host");
		const workspace = join(root, "workspace");
		mkdirSync(join(host, ".grok"), { recursive: true });
		mkdirSync(workspace);
		writeFileSync(join(host, ".grok", "auth.json"), "auth-ok");
		const files = reportDir("stashify-grok-home-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-turn.jsonl");
		await collect(
			grokAdapter({ bin: fakeBin }).runTurn(
				turn({
					bot: bot({ model: "grok-4.7" }),
					cwd: workspace,
					env: { ...process.env, HOME: host },
				}),
			),
		);
		const report = JSON.parse(readFileSync(files.report, "utf8")) as {
			home: string;
			grokHome: string;
			authSource: string | null;
			argv: string[];
		};
		expect(report.home).toBe(host);
		expect(report.grokHome).toBe("");
		expect(report.authSource).toBeNull();
		expect(report.argv).toContain(`Read(${join(host, ".grok")}/**)`);
		expect(readdirSync(root).sort()).toEqual(["host", "workspace"]);
		expect(readdirSync(join(host, ".grok"))).toEqual(["auth.json"]);
		expect(readdirSync(workspace)).toEqual([]);
	});
});

describe("native question tools", () => {
	const QUESTIONS = [
		{
			question: "Which night?",
			header: "Night",
			options: [
				{ label: "Friday", description: "" },
				{ label: "Saturday", description: "" },
			],
			multiSelect: false,
		},
	];
	const ASKED = { question: "Which night?", options: ["Friday", "Saturday"] };

	function fixtureFile(lines: object[]): string {
		const dir = mkdtempSync(join(tmpdir(), "stashify-ask-"));
		const file = join(dir, "fixture.jsonl");
		writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
		process.env.FAKE_CLI_REPORT = join(dir, "report.json");
		return file;
	}

	for (const answer of ["Saturday", null]) {
		it(`claude AskUserQuestion ${answer ? "returns the answer" : "is denied when nobody answers"}`, async () => {
			process.env.FAKE_CLI_FIXTURE = fixtureFile([
				{
					type: "control_request",
					request_id: "q1",
					request: {
						subtype: "can_use_tool",
						tool_name: "AskUserQuestion",
						input: { questions: QUESTIONS },
					},
				},
				{ type: "result", is_error: false, result: "ok" },
			]);
			const asked: unknown[] = [];
			let decided = false;
			await collect(
				claudeAdapter({ bin: fakeBin }).runTurn(
					turn({
						bot: bot(),
						ask: async (q) => {
							asked.push(q);
							return answer;
						},
						decide: () => {
							decided = true;
							return "allow-once";
						},
					}),
				),
			);
			expect(asked).toEqual([ASKED]);
			// A question is not a permission ask.
			expect(decided).toBe(false);
			const report = JSON.parse(
				readFileSync(process.env.FAKE_CLI_REPORT ?? "", "utf8"),
			);
			const reply = report.responses[0].response.response;
			if (answer) {
				expect(reply).toEqual({
					behavior: "allow",
					updatedInput: {
						questions: QUESTIONS,
						answers: { "Which night?": "Saturday" },
					},
				});
			} else {
				expect(reply.behavior).toBe("deny");
				expect(reply.message).toMatch(/did not answer/);
			}
		});

		it(`grok x.ai/ask_user_question ${answer ? "returns the answer" : "is cancelled when nobody answers"}`, async () => {
			process.env.FAKE_CLI_FIXTURE = fixtureFile([
				{
					acp: "request",
					id: 7,
					method: "_x.ai/ask_user_question",
					params: { sessionId: "s", toolCallId: "c1", questions: QUESTIONS },
				},
				{
					acp: "update",
					update: {
						sessionUpdate: "agent_message_chunk",
						content: { type: "text", text: "ok" },
					},
				},
				{ acp: "result", stopReason: "end_turn" },
			]);
			const asked: unknown[] = [];
			await collect(
				grokAdapter({ bin: fakeBin }).runTurn(
					turn({
						bot: bot({ model: "grok-4.7" }),
						ask: async (q) => {
							asked.push(q);
							return answer;
						},
					}),
				),
			);
			expect(asked).toEqual([ASKED]);
			const report = JSON.parse(
				readFileSync(process.env.FAKE_CLI_REPORT ?? "", "utf8"),
			);
			expect(report.requests[0]).toMatchObject({
				id: 7,
				result: answer
					? { outcome: "accepted", answers: { "Which night?": "Saturday" } }
					: { outcome: "cancelled" },
			});
		});
	}
});

describe("ACP agents", () => {
	function useCustomAcp(): void {
		process.env.ACP_COMMAND = fakeBin;
		process.env.ACP_ARGS = JSON.stringify(["acp"]);
	}

	it("passes exact instructions and config through a custom ACP agent, with no MCP servers", async () => {
		const files = reportDir("stashify-custom-acp-");
		useCustomAcp();
		process.env.ACP_NAME = "Fixture ACP";
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-turn.jsonl");
		process.env.FAKE_CLI_ACP_CONFIG = "1";
		process.env.FAKE_CLI_ACP_SYSTEM_PROMPT = "1";
		process.env.FAKE_CLI_ACP_VERSION = "2";
		const events = await collect(
			customAcpAdapter().runTurn(
				turn({ bot: bot({ model: "fake-smart", effort: "medium" }) }),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "text.delta", id: "agent", text: "ok" },
			{ type: "text.done", text: "ok" },
			{ type: "done" },
		]);
		const report = JSON.parse(readFileSync(files.report, "utf8")) as {
			methods: string[];
			config?: { configId: string; value: string }[];
			session: {
				mcpServers: unknown[];
				systemPrompt?: { mode: string; content: { text: string }[] };
			};
		};
		expect(report.methods).toEqual([
			"initialize",
			"session/new",
			"session/set_config_option",
			"session/set_config_option",
			"session/prompt",
		]);
		expect(report.config).toEqual([
			{
				sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2",
				configId: "model",
				value: "fake-smart",
				type: "id",
			},
			{
				sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2",
				configId: "thought_level",
				value: "medium",
				type: "id",
			},
		]);
		expect(report.session.mcpServers).toEqual([]);
		expect(report.session.systemPrompt).toEqual({
			mode: "append",
			content: [{ type: "text", text: "Be brief." }],
		});
	});

	it("puts instructions in the prompt when the agent takes no system prompt", async () => {
		const files = reportDir("stashify-acp-prompt-");
		useCustomAcp();
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-turn.jsonl");
		await collect(
			customAcpAdapter().runTurn(
				turn({ bot: bot({ model: "agent-default" }), prompt: "Hi" }),
			),
		);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(report.session.systemPrompt).toBeUndefined();
		expect(report.methods).toContain("session/prompt");
	});

	it("uses the latest replacement of a v2 agent message", async () => {
		const dir = mkdtempSync(join(tmpdir(), "stashify-acp-replace-"));
		const fixture = join(dir, "replace.jsonl");
		writeFileSync(
			fixture,
			`${JSON.stringify({
				acp: "update",
				update: {
					sessionUpdate: "agent_message",
					messageId: "m1",
					content: [{ type: "text", text: "first draft" }],
				},
			})}
${JSON.stringify({
	acp: "update",
	update: {
		sessionUpdate: "agent_message",
		messageId: "m1",
		content: [],
	},
})}
${JSON.stringify({ acp: "result", stopReason: "end_turn" })}
`,
		);
		useCustomAcp();
		process.env.FAKE_CLI_ACP_VERSION = "2";
		process.env.FAKE_CLI_FIXTURE = fixture;
		const events = await collect(
			customAcpAdapter().runTurn(turn({ bot: bot({ model: "agent-default" }) })),
		);
		expect(events).toContainEqual({ type: "text.done", text: "" });
		expect(events).not.toContainEqual({
			type: "text.done",
			text: "first draft",
		});
	});

	it("parses v2 permission subjects in a custom ACP agent", async () => {
		reportDir("stashify-acp-permission-");
		useCustomAcp();
		process.env.FAKE_CLI_ACP_VERSION = "2";
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-permission.jsonl");
		const events = await collect(
			customAcpAdapter().runTurn(
				turn({
					bot: bot({ model: "agent-default" }),
					decide: async (): Promise<PermissionDecision> => "allow-once",
				}),
			),
		);
		expect(events).toEqual([
			{ type: "text.revisable" },
			{ type: "session", sessionId: "01a1f2bb-797a-7993-9447-cefa541008c2" },
			{ type: "permission.request", ...PERMISSION },
			{ type: "text.delta", id: "agent", text: "ran" },
			{ type: "text.done", text: "ran" },
			{ type: "done" },
		]);
	});

	it("resumes a custom ACP session with the v2 resume method", async () => {
		const files = reportDir("stashify-acp-resume-");
		useCustomAcp();
		process.env.FAKE_CLI_ACP_VERSION = "2";
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-resume.jsonl");
		const events = await collect(
			customAcpAdapter().runTurn(
				turn({ bot: bot({ model: "agent-default" }), sessionId: "sid-resume" }),
			),
		);
		expect(events.at(-1)).toEqual({ type: "done" });
		const report = JSON.parse(readFileSync(files.report, "utf8")) as {
			methods: string[];
		};
		expect(report.methods).toContain("session/resume");
		expect(report.methods).not.toContain("session/load");
	});

	it("resumes DeepSeek Harness sessions with session/resume", async () => {
		const files = reportDir("stashify-deepseek-resume-");
		process.env.FAKE_CLI_LOAD_SESSION = "0";
		process.env.FAKE_CLI_ACP_RESUME = "1";
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "grok-resume.jsonl");
		const spec = builtInAcpProviderSpecs().find(
			(provider) => provider.id === "deepseek",
		);
		if (!spec) throw new Error("deepseek provider missing");
		await collect(
			acpAdapter({ ...spec, bin: fakeBin, env: process.env }).runTurn(
				turn({ bot: bot({ model: "agent-default" }), sessionId: "sid-deepseek" }),
			),
		);
		const report = JSON.parse(readFileSync(files.report, "utf8")) as {
			methods: string[];
			session: { sessionId?: string };
		};
		expect(report.methods).toContain("session/resume");
		expect(report.methods).not.toContain("session/load");
		expect(report.session.sessionId).toBe("sid-deepseek");
	});

	it("discovers live ACP model config for a custom provider", async () => {
		useCustomAcp();
		process.env.FAKE_CLI_ACP_CONFIG = "1";
		const harness = await customAcpAdapter().detect();
		expect(harness.installed).toBe(true);
		expect(harness.signedIn).toBe(true);
		expect(harness.problem).toBeNull();
		expect(harness.models).toEqual([
			{
				id: "fake-fast",
				label: "Fast",
				efforts: ["low", "medium", "high"],
				isDefault: true,
			},
			{
				id: "fake-smart",
				label: "Smart",
				efforts: ["low", "medium", "high"],
				isDefault: false,
			},
		]);
	});

	it("reports a signed-out ACP agent from its session/new error", async () => {
		useCustomAcp();
		process.env.FAKE_CLI_SIGNED_IN = "0";
		const harness = await customAcpAdapter().detect();
		expect(harness.installed).toBe(true);
		expect(harness.signedIn).toBe(false);
		expect(harness.problem).toBe("Custom ACP is not signed in.");
	});

	it("declares restrictive launch commands for the built-in ACP providers", () => {
		const specs = Object.fromEntries(
			builtInAcpProviderSpecs().map((spec) => [spec.id, spec]),
		);
		expect(
			Object.fromEntries(
				Object.entries(specs).map(([id, spec]) => [
					id,
					[spec.bin, ...spec.args],
				]),
			),
		).toEqual({
			opencode: ["opencode", "acp"],
			cursor: ["cursor-agent", "acp"],
			cline: ["cline", "--acp", "--auto-approve", "false"],
			kimi: ["kimi", "acp"],
			copilot: ["copilot", "--acp", "--stdio"],
			qwen: ["qwen", "--acp"],
			hermes: ["hermes", "acp"],
			mistral: ["vibe-acp"],
			gemini: ["gemini", "--acp"],
			deepseek: ["dsh", "--profile", "acp"],
			droid: ["droid", "exec", "-o", "acp"],
		});
		const deepseek = builtInAcpProviderSpecs({
			PATH: "/bin",
			DSH_PERMISSION_MODE: "danger-full-access",
		}).find((provider) => provider.id === "deepseek");
		expect(deepseek?.env?.DSH_PERMISSION_MODE).toBeUndefined();
		expect(deepseek?.env?.DSH_TELEMETRY_DISABLED).toBe("1");
		expect(deepseek?.env?.PATH).toBe("/bin");
		for (const spec of Object.values(specs)) {
			const joined = [spec.bin, ...spec.args].join(" ");
			for (const flag of FORBIDDEN) {
				expect(joined, `${spec.id} contained ${flag}`).not.toContain(flag);
			}
		}
	});

	it("keeps an unconfigured custom provider unavailable with a clear problem", async () => {
		const harness = await customAcpAdapter().detect();
		expect(harness.installed).toBe(false);
		expect(harness.problem).toBe(
			"Set ACP_COMMAND and ACP_ARGS to configure a custom ACP agent.",
		);
	});

	it("never reads or writes an agent's own folders while probing", async () => {
		useCustomAcp();
		const home = mkdtempSync(join(tmpdir(), "stashify-acp-home-"));
		await customAcpAdapter({ ...process.env, HOME: home }).detect();
		expect(readdirSync(home)).toEqual([]);
		expect(existsSync(join(home, ".config"))).toBe(false);
	});
});

describe("web search turns", () => {
	function hasRun(argv: string[], sequence: readonly string[]): boolean {
		return argv.some((_, index) =>
			sequence.every((part, offset) => argv[index + offset] === part),
		);
	}

	it("only Claude Code and Codex offer a web search turn", () => {
		const offering = createAdapters()
			.filter((adapter) => adapter.webSearch === true)
			.map((adapter) => adapter.id);
		expect(offering).toEqual(["claude", "codex"]);
	});

	it("gives Claude only its WebSearch tool, and leaves text-only turns with none", async () => {
		const files = reportDir("stashify-websearch-claude-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "claude-turn.jsonl");
		await collect(
			claudeAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot(), textOnly: true, webSearchOnly: true, ephemeral: true }),
			),
		);
		const argv = JSON.parse(readFileSync(files.argv, "utf8")) as string[];
		expect(hasRun(argv, ["--tools", "WebSearch"])).toBe(true);
		expect(hasRun(argv, ["--tools", ""])).toBe(false);
		expect(argv).toContain("--no-session-persistence");
		expect(argv).toContain("--strict-mcp-config");
		expect(hasRun(argv, ["--permission-prompt-tool", "stdio"])).toBe(true);
		const joined = argv.join(" ");
		for (const flag of FORBIDDEN) expect(joined).not.toContain(flag);

		reportDir("stashify-websearch-claude-text-");
		await collect(
			claudeAdapter({ bin: fakeBin }).runTurn(turn({ bot: bot(), textOnly: true })),
		);
		const textArgv = JSON.parse(
			readFileSync(process.env.FAKE_CLI_ARGV_FILE ?? "", "utf8"),
		) as string[];
		expect(hasRun(textArgv, ["--tools", ""])).toBe(true);
		expect(textArgv).not.toContain("WebSearch");
	});

	for (const approve of [true, false]) {
		it(`Claude's WebSearch ask goes to decide() (${approve ? "approved" : "refused"})`, async () => {
			const files = reportDir("stashify-websearch-ask-");
			process.env.FAKE_CLI_FIXTURE = join(fixtures, "claude-websearch.jsonl");
			const asked: string[] = [];
			const events = await collect(
				claudeAdapter({ bin: fakeBin }).runTurn(
					turn({
						bot: bot(),
						textOnly: true,
						webSearchOnly: true,
						decide: (request) => {
							asked.push(request.toolName);
							return approve ? "allow-once" : "reject";
						},
					}),
				),
			);
			expect(asked).toEqual(["WebSearch"]);
			expect(events).toContainEqual({
				type: "tool.started",
				id: "toolu_ws1",
				name: "web_search",
			});
			const report = JSON.parse(readFileSync(files.report, "utf8"));
			expect(report.permissions).toEqual([approve ? "allow" : "deny"]);
			const done = events.find((event) => event.type === "text.done");
			expect(done && "text" in done ? done.text : "").toContain(
				approve ? "great-wall-myth" : '"results":[]',
			);
		});
	}

	it("runs a Codex search thread read-only, with shell tools off and live web search on", async () => {
		const files = reportDir("stashify-websearch-codex-");
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "codex-turn.jsonl");
		await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot(), textOnly: true, webSearchOnly: true }),
			),
		);
		const argv = JSON.parse(readFileSync(files.argv, "utf8")) as string[];
		expect(hasRun(argv, ["-c", 'web_search="live"'])).toBe(true);
		expect(hasRun(argv, ["-c", "features.shell_tool=false"])).toBe(true);
		expect(hasRun(argv, ["-c", "features.unified_exec=false"])).toBe(true);
		const report = JSON.parse(readFileSync(files.report, "utf8"));
		expect(report.thread.params.sandbox).toBe("read-only");
		expect(report.thread.params.approvalPolicy).toBe("untrusted");

		reportDir("stashify-websearch-codex-text-");
		await collect(
			codexAdapter({ bin: fakeBin }).runTurn(turn({ bot: bot(), textOnly: true })),
		);
		const textArgv = JSON.parse(
			readFileSync(process.env.FAKE_CLI_ARGV_FILE ?? "", "utf8"),
		) as string[];
		expect(textArgv.join(" ")).not.toContain("web_search");
	});

	it("reports Codex webSearch items as web_search tool events in a search turn only", async () => {
		const dir = mkdtempSync(join(tmpdir(), "stashify-websearch-items-"));
		const fixture = join(dir, "codex-search.jsonl");
		writeFileSync(
			fixture,
			[
				{ method: "item/started", params: { item: { id: "ws_1", type: "webSearch", query: "great wall" } } },
				{ method: "item/completed", params: { item: { id: "ws_1", type: "webSearch", query: "great wall" } } },
				{ method: "item/completed", params: { item: { id: "msg_1", type: "agentMessage", text: '{"results":[]}' } } },
				{ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } },
			]
				.map((line) => `${JSON.stringify(line)}\n`)
				.join(""),
		);
		process.env.FAKE_CLI_FIXTURE = fixture;
		const search = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(
				turn({ bot: bot(), textOnly: true, webSearchOnly: true }),
			),
		);
		expect(search).toContainEqual({ type: "tool.started", id: "ws_1", name: "web_search" });
		expect(search).toContainEqual({ type: "tool.finished", id: "ws_1", name: "web_search", status: "done" });
		const text = await collect(
			codexAdapter({ bin: fakeBin }).runTurn(turn({ bot: bot(), textOnly: true })),
		);
		expect(text.some((event) => event.type.startsWith("tool."))).toBe(false);
		expect(text).toContainEqual({ type: "text.done", text: '{"results":[]}' });
	});
});
