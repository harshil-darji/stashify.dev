// Vendored from Plush (packages/harness/src/acp-providers.ts), Apache-2.0: the built-in ACP agents
// and the custom one. Trimmed for Stashify: none of Plush's per-agent sandbox sign-in helpers
// (they copy or rewrite each agent's credential files); each agent finds its own sign-in. Adding
// another ACP agent is one entry in builtInAcpProviderSpecs().
import type { Effort, Harness, HarnessAdapter, Model } from "./types";
import type { AcpProviderSpec } from "./acp";
import { acpAdapter } from "./acp";

function envWith(
	base: NodeJS.ProcessEnv,
	entries: Record<string, string>,
): NodeJS.ProcessEnv {
	return { ...base, ...entries };
}

function envWithout(
	base: NodeJS.ProcessEnv,
	names: readonly string[],
	entries: Record<string, string> = {},
): NodeJS.ProcessEnv {
	const env = { ...base };
	for (const key of Object.keys(env)) {
		if (names.some((name) => key.toUpperCase() === name)) delete env[key];
	}
	return { ...env, ...entries };
}

const STATIC_EFFORTS = ["low", "medium", "high", "xhigh"] as const;

function agentDefault(efforts: readonly Effort[] = STATIC_EFFORTS): Model[] {
	return [
		{
			id: "agent-default",
			label: "Agent default",
			efforts: [...efforts],
			isDefault: true,
		},
	];
}

function signInWith(bin: string): string {
	return `Run ${bin} in a terminal on the server and sign in there.`;
}

/**
 * `base` is the environment every agent starts from (Stashify passes its own minus its secrets).
 * Cursor runs without --approve-mcps: Stashify's turns use no MCP servers.
 */
export function builtInAcpProviderSpecs(
	base: NodeJS.ProcessEnv = process.env,
): AcpProviderSpec[] {
	return [
		{
			id: "opencode",
			name: "OpenCode",
			bin: "opencode",
			args: ["acp"],
			env: envWithout(base, ["OPENCODE_PERMISSION"], {
				OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
			}),
			fallbackModels: agentDefault(),
			signIn: "Run opencode auth login in a terminal on the server.",
		},
		{
			id: "cursor",
			name: "Cursor",
			bin: "cursor-agent",
			args: ["acp"],
			env: base,
			fallbackModels: agentDefault(),
			signIn: "Run cursor-agent login in a terminal on the server.",
		},
		{
			id: "cline",
			name: "Cline",
			bin: "cline",
			args: ["--acp", "--auto-approve", "false"],
			env: envWith(base, {
				CLINE_SESSION_BACKEND_MODE: "local",
				CLINE_NO_AUTO_UPDATE: "1",
			}),
			fallbackModels: agentDefault(),
			signIn: signInWith("cline"),
		},
		{
			id: "kimi",
			name: "Kimi",
			bin: "kimi",
			args: ["acp"],
			env: envWith(base, { KIMI_CLI_NO_AUTO_UPDATE: "1" }),
			fallbackModels: agentDefault(),
			signIn: signInWith("kimi"),
		},
		{
			id: "copilot",
			name: "GitHub Copilot",
			bin: "copilot",
			args: ["--acp", "--stdio"],
			env: envWithout(base, ["COPILOT_ALLOW_ALL"]),
			fallbackModels: agentDefault(),
			signIn: signInWith("copilot"),
		},
		{
			id: "qwen",
			name: "Qwen",
			bin: "qwen",
			args: ["--acp"],
			env: base,
			fallbackModels: agentDefault(),
			signIn: signInWith("qwen"),
		},
		{
			id: "hermes",
			name: "Hermes",
			bin: "hermes",
			args: ["acp"],
			env: base,
			fallbackModels: agentDefault(),
			signIn: signInWith("hermes"),
		},
		{
			id: "mistral",
			name: "Mistral Vibe",
			bin: "vibe-acp",
			args: [],
			env: envWith(base, {
				VIBE_ENABLE_TELEMETRY: "false",
				VIBE_EXPERIMENTAL_ENABLE_MODEL_CATALOG: "true",
			}),
			fallbackModels: agentDefault(),
			signIn: signInWith("vibe"),
		},
		{
			id: "gemini",
			name: "Gemini CLI",
			bin: "gemini",
			args: ["--acp"],
			env: base,
			fallbackModels: agentDefault(),
			signIn: signInWith("gemini"),
		},
		{
			id: "deepseek",
			name: "DeepSeek Harness",
			bin: "dsh",
			args: ["--profile", "acp"],
			env: envWithout(base, ["DSH_PERMISSION_MODE"], {
				DSH_TELEMETRY_DISABLED: "1",
			}),
			fallbackModels: agentDefault(),
			signIn: signInWith("dsh"),
		},
		{
			id: "droid",
			name: "Factory Droid",
			bin: "droid",
			args: ["exec", "-o", "acp"],
			env: base,
			configValues: [{ configId: "autonomy_level", value: "normal" }],
			fallbackModels: agentDefault(),
			signIn: signInWith("droid"),
		},
	];
}

export function builtInAcpAdapters(
	base: NodeJS.ProcessEnv = process.env,
	bins: Partial<Record<string, string>> = {},
): HarnessAdapter[] {
	return builtInAcpProviderSpecs(base).map((spec) =>
		acpAdapter({ ...spec, bin: bins[spec.id] ?? spec.bin }),
	);
}

function parseArgs(raw: string | undefined): string[] | null {
	if (!raw) return ["acp"];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (
			Array.isArray(parsed) &&
			parsed.every((arg) => typeof arg === "string" && arg.length > 0)
		) {
			return parsed;
		}
	} catch {
		return null;
	}
	return null;
}

function customProblem(
	command: string | undefined,
	args: string[] | null,
): string | null {
	if (!command) {
		return "Set ACP_COMMAND and ACP_ARGS to configure a custom ACP agent.";
	}
	if (!args) {
		return "ACP_ARGS must be a JSON array of command arguments.";
	}
	return null;
}

export const CUSTOM_ACP_SIGN_IN =
	"Sign in with the agent's own tool in a terminal on the server.";

/** ACP_COMMAND, ACP_ARGS (a JSON array) and ACP_NAME, read from `base`. */
export function customAcpAdapter(
	base: NodeJS.ProcessEnv = process.env,
): HarnessAdapter {
	const command = base.ACP_COMMAND?.trim();
	const args = parseArgs(base.ACP_ARGS);
	const problem = customProblem(command, args);
	const name = base.ACP_NAME?.trim() || "Custom ACP";
	const spec: AcpProviderSpec = {
		id: "acp",
		name,
		bin: command || "stashify-acp-unconfigured",
		args: args ?? ["acp"],
		env: base,
		fallbackModels: agentDefault([]),
		signIn: CUSTOM_ACP_SIGN_IN,
	};
	const adapter = acpAdapter(spec);
	return {
		id: "acp",
		async detect(): Promise<Harness> {
			if (problem) {
				return {
					id: "acp",
					name,
					installed: false,
					version: null,
					signedIn: null,
					models: [],
					problem,
				};
			}
			return adapter.detect();
		},
		runTurn(input) {
			if (problem) {
				return (async function* () {
					yield { type: "error" as const, message: problem };
				})();
			}
			return adapter.runTurn(input);
		},
	};
}
