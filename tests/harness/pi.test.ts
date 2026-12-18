// Plush's Pi adapter tests (packages/harness/test/pi-muse.test.ts), Apache-2.0, without the
// sandbox test (Stashify runs no sandbox and copies no sign-in) and without Muse.
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type {
	HarnessBot,
	HarnessPermissionRequest,
	HarnessQuestion,
	TurnEvent,
	TurnInput,
} from "../../server/ai/harness";
import { piAdapter } from "../../server/ai/harness";

const fakeBin = resolve(import.meta.dirname, "fake-cli.mjs");
const fixtures = resolve(import.meta.dirname, "fixtures");

const originalEnv = { ...process.env };
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnv)) {
			delete process.env[key];
		}
	}
	Object.assign(process.env, originalEnv);
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeBot(overrides: Partial<HarnessBot> & { harness?: string } = {}): HarnessBot {
	const { harness: _harness, ...rest } = overrides;
	return {
		id: "bot-1",
		instructions: "Be concise.",
		model: "",
		effort: null,
		...rest,
	};
}

function makeTurn(overrides: Partial<TurnInput> = {}): TurnInput {
	return {
		bot: makeBot(),
		prompt: "Check status",
		sessionId: null,
		cwd: process.cwd(),
		signal: new AbortController().signal,
		...overrides,
	};
}

async function collect(stream: AsyncIterable<TurnEvent>): Promise<TurnEvent[]> {
	const out: TurnEvent[] = [];
	for await (const event of stream) {
		out.push(event);
	}
	return out;
}

describe("pi adapter", () => {
	it("detects installed pi and its models by asking pi, without opening its auth file", async () => {
		const dir = makeTempDir("stashify-pi-detect-");
		const agentDir = join(dir, "agent");
		mkdirSync(agentDir, { recursive: true });
		process.env.PI_CODING_AGENT_DIR = agentDir;
		process.env.FAKE_CLI_VERSION = "pi 0.48.2";

		const harness = await piAdapter(fakeBin).detect();
		expect(harness).toEqual({
			id: "pi",
			name: "Pi",
			installed: true,
			version: "0.48.2",
			signedIn: true,
			models: [
				{
					id: "anthropic/claude-sonnet-4",
					label: "Claude Sonnet 4",
					efforts: ["low", "medium", "high", "xhigh"],
					isDefault: true,
				},
				{
					id: "openai/gpt-5-mini",
					label: "GPT-5 Mini",
					efforts: [],
					isDefault: false,
				},
			],
			problem: null,
		});
		expect(readdirSync(agentDir)).toEqual([]);
	});

	it("reports signed out when pi has no provider credentials or models", async () => {
		const dir = makeTempDir("stashify-pi-signedout-");
		process.env.PI_CODING_AGENT_DIR = join(dir, "missing");
		delete process.env.ANTHROPIC_API_KEY;
		delete process.env.OPENAI_API_KEY;
		delete process.env.GEMINI_API_KEY;
		process.env.FAKE_CLI_SIGNED_IN = "0";

		const harness = await piAdapter(fakeBin).detect();
		expect(harness.installed).toBe(true);
		expect(harness.signedIn).toBe(false);
		expect(harness.models).toEqual([]);
		expect(harness.problem).toBe("Pi is not signed in.");
	});

	it("runs a Pi RPC transcript with approval mapping, question mapping, tools, and streaming", async () => {
		const dir = makeTempDir("stashify-pi-turn-");
		const reportFile = join(dir, "report.json");
		process.env.FAKE_CLI_REPORT = reportFile;
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "pi-turn.jsonl");

		const asks: HarnessPermissionRequest[] = [];
		const questions: HarnessQuestion[] = [];
		const events = await collect(
			piAdapter(fakeBin).runTurn(
				makeTurn({
					bot: makeBot({
						harness: "pi",
						model: "anthropic/claude-sonnet-4",
						effort: "high",
						instructions: "Stay focused.",
					}),
					decide: async (request) => {
						asks.push(request);
						return "allow-once" as const;
					},
					ask: async (question) => {
						questions.push(question);
						return "web";
					},
				}),
			),
		);

		expect(asks).toEqual([
			{
				kind: "execute",
				title: "git status",
				toolName: "bash",
				input: { command: "git status" },
			},
		]);
		expect(questions).toEqual([
			{
				question: "Which target should I build?",
				options: ["web", "desktop"],
			},
		]);
		expect(events).toEqual([
			{ type: "session", sessionId: "/tmp/pi-sess-1.jsonl" },
			{
				type: "permission.request",
				kind: "execute",
				title: "git status",
				toolName: "bash",
				input: { command: "git status" },
			},
			{
				type: "tool.started",
				id: "call-1",
				name: "bash",
				detail: "git status",
			},
			{
				type: "tool.finished",
				id: "call-1",
				name: "bash",
				status: "done",
			},
			{ type: "text.delta", text: "All " },
			{ type: "text.delta", text: "clear." },
			{ type: "text.done", text: "All clear." },
			{ type: "done" },
		]);

		const report = JSON.parse(readFileSync(reportFile, "utf8")) as {
			argv: string[];
			commands: Array<{ type: string; message?: string }>;
			uiResponses: Array<{
				type: string;
				id: string;
				confirmed?: boolean;
				value?: string;
			}>;
		};
		expect(report.argv).toContain("--mode");
		expect(report.argv).toContain("rpc");
		expect(report.argv).toContain("--model");
		expect(report.argv).toContain("anthropic/claude-sonnet-4");
		expect(report.argv).toContain("--thinking");
		expect(report.argv).toContain("high");
		expect(report.argv).toContain("--append-system-prompt");
		expect(report.argv).toContain("Stay focused.");
		expect(report.argv).toContain("--no-mcp");
		expect(report.commands.map((c) => c.type)).toEqual(["get_state", "prompt"]);
		expect(report.uiResponses).toEqual([
			{
				type: "extension_ui_response",
				id: "ui-confirm-1",
				confirmed: true,
			},
			{
				type: "extension_ui_response",
				id: "ui-select-1",
				value: "web",
			},
		]);
	});

	it("forwards rejected approvals, cancelled questions, and session resume for Pi", async () => {
		const dir = makeTempDir("stashify-pi-deny-");
		const reportFile = join(dir, "report.json");
		process.env.FAKE_CLI_REPORT = reportFile;
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "pi-turn.jsonl");

		await collect(
			piAdapter(fakeBin).runTurn(
				makeTurn({
					sessionId: "/tmp/existing-pi-session.jsonl",
					decide: async () => "reject" as const,
					ask: async () => null,
				}),
			),
		);

		const report = JSON.parse(readFileSync(reportFile, "utf8")) as {
			argv: string[];
			uiResponses: Array<{
				id: string;
				confirmed?: boolean;
				cancelled?: boolean;
			}>;
		};
		expect(report.argv).toContain("--session");
		expect(report.argv).toContain("/tmp/existing-pi-session.jsonl");
		expect(report.uiResponses).toEqual([
			{
				type: "extension_ui_response",
				id: "ui-confirm-1",
				confirmed: false,
			},
			{
				type: "extension_ui_response",
				id: "ui-select-1",
				cancelled: true,
			},
		]);
	});


	it("blocks tool calls in the Pi approval extension when the owner denies", async () => {
		type ToolCallHandler = (
			event: Record<string, unknown>,
			ctx: {
				ui: {
					confirm: (title: string, message: string) => Promise<boolean>;
				};
			},
		) => Promise<unknown>;
		const mod = (await import(
			pathToFileURL(
				resolve(import.meta.dirname, "../../server/ai/harness/pi-approval-extension.mjs"),
			).href
		)) as {
			default: (pi: {
				on: (eventName: string, fn: ToolCallHandler) => void;
			}) => void;
		};
		let handler: ToolCallHandler | undefined;
		mod.default({
			on(eventName, fn) {
				if (eventName === "tool_call") handler = fn;
			},
		});
		if (!handler) throw new Error("expected tool_call handler");

		const calls: Array<{ title: string; message: string }> = [];
		const allowed = await handler(
			{ toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
			{
				ui: {
					confirm: async (title, message) => {
						calls.push({ title, message });
						return true;
					},
				},
			},
		);
		expect(allowed).toBeUndefined();
		expect(calls[0]?.title).toBe("plush:tool_approval");
		expect(JSON.parse(calls[0]?.message ?? "{}")).toEqual({
			toolCallId: "c1",
			toolName: "bash",
			input: { command: "ls" },
		});

		const blocked = await handler(
			{ toolCallId: "c2", toolName: "bash", input: { command: "rm -rf /" } },
			{
				ui: {
					confirm: async () => false,
				},
			},
		);
		expect(blocked).toMatchObject({ block: true });
	});

	it("finishes Pi turns that end with agent_end alone without hanging", async () => {
		const dir = makeTempDir("stashify-pi-agent-end-");
		const fixtureFile = join(dir, "pi-agent-end.jsonl");
		writeFileSync(
			fixtureFile,
			`${[
				JSON.stringify({
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: "Done." },
				}),
				JSON.stringify({ type: "agent_end" }),
			].join("\n")}\n`,
		);
		process.env.FAKE_CLI_FIXTURE = fixtureFile;

		const events = await collect(
			piAdapter(fakeBin).runTurn(makeTurn({ bot: makeBot({ harness: "pi" }) })),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "/tmp/pi-sess-1.jsonl" },
			{ type: "text.delta", text: "Done." },
			{ type: "text.done", text: "Done." },
			{ type: "done" },
		]);
	});

	it("reports aborted Pi turns when agent_settled follows agent_end", async () => {
		const dir = makeTempDir("stashify-pi-aborted-");
		const fixtureFile = join(dir, "pi-aborted.jsonl");
		writeFileSync(
			fixtureFile,
			`${[
				JSON.stringify({
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: "Partial" },
				}),
				JSON.stringify({ type: "agent_end" }),
				JSON.stringify({ type: "agent_settled", aborted: true }),
			].join("\n")}\n`,
		);
		process.env.FAKE_CLI_FIXTURE = fixtureFile;

		const events = await collect(
			piAdapter(fakeBin).runTurn(makeTurn({ bot: makeBot({ harness: "pi" }) })),
		);
		expect(events).toEqual([
			{ type: "session", sessionId: "/tmp/pi-sess-1.jsonl" },
			{ type: "text.delta", text: "Partial" },
			{ type: "error", message: "Pi turn aborted." },
		]);
	});
	it("runs a text-only Pi turn with no tools and no saved session", async () => {
		const dir = makeTempDir("stashify-pi-textonly-");
		const reportFile = join(dir, "report.json");
		process.env.FAKE_CLI_REPORT = reportFile;
		process.env.FAKE_CLI_FIXTURE = join(fixtures, "pi-turn.jsonl");
		await collect(
			piAdapter(fakeBin).runTurn(makeTurn({ textOnly: true, ephemeral: true })),
		);
		const report = JSON.parse(readFileSync(reportFile, "utf8")) as { argv: string[] };
		expect(report.argv).toContain("--no-tools");
		expect(report.argv).toContain("--no-session");
		expect(report.argv).toContain("--no-mcp");
	});
});

