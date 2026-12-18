// The command-line AI tools Stashify can run, from Plush's harness (packages/harness/src/index.ts,
// Apache-2.0). Each entry is one adapter plus what the settings row shows before detect() runs:
// its plain-text name, the command it looks for and how the owner signs in, in a terminal.
// Adding a tool that speaks ACP is one entry in builtInAcpProviderSpecs().
import type { HarnessAdapter, HarnessId } from "./types";
import { builtInAcpProviderSpecs, CUSTOM_ACP_SIGN_IN, customAcpAdapter } from "./acp-providers";
import { acpAdapter } from "./acp";
import { claudeAdapter } from "./claude";
import { codexAdapter } from "./codex";
import { grokAdapter } from "./grok";
import { piAdapter } from "./pi";

export type * from "./types";
export { acpAdapter, runAcpTurn, type AcpProviderSpec } from "./acp";
export { builtInAcpAdapters, builtInAcpProviderSpecs, customAcpAdapter } from "./acp-providers";
export { claudeAdapter } from "./claude";
export { codexAdapter } from "./codex";
export { grokAdapter } from "./grok";
export { piAdapter } from "./pi";
export { DETECT_MS, runCapture, startCli, windowsCommand } from "./spawn";
export { EFFORTS, effortsOf, versionOf } from "./util";

export interface HarnessOptions {
	/** The environment every CLI starts from; process.env when absent. */
	env?: NodeJS.ProcessEnv;
	/** Command overrides by adapter id (e.g. from CLAUDE_BIN). */
	bins?: Partial<Record<HarnessId, string>>;
}

export interface HarnessEntry {
	id: HarnessId;
	name: string;
	/** The command looked for. */
	bin: string;
	signIn: string;
	adapter: HarnessAdapter;
}

export function harnessEntries(options: HarnessOptions = {}): HarnessEntry[] {
	const env = options.env;
	const base = env ?? process.env;
	const bin = (id: HarnessId, fallback: string) => options.bins?.[id] || fallback;
	const claude = bin("claude", "claude");
	const codex = bin("codex", "codex");
	const grok = bin("grok", "grok");
	const pi = bin("pi", "pi");
	const custom = customAcpAdapter(base);
	return [
		{ id: "claude", name: "Claude Code", bin: claude, signIn: "Run claude in a terminal on the server, then type /login.", adapter: claudeAdapter({ bin: claude, env }) },
		{ id: "codex", name: "Codex", bin: codex, signIn: "Run codex login in a terminal on the server.", adapter: codexAdapter({ bin: codex, env }) },
		{ id: "grok", name: "Grok", bin: grok, signIn: "Run grok login in a terminal on the server.", adapter: grokAdapter({ bin: grok, env }) },
		...builtInAcpProviderSpecs(base).map((spec) => {
			const command = bin(spec.id, spec.bin);
			return {
				id: spec.id,
				name: spec.name,
				bin: command,
				signIn: spec.signIn ?? `Run ${spec.bin} in a terminal on the server and sign in there.`,
				adapter: acpAdapter({ ...spec, bin: command }),
			};
		}),
		{ id: "pi", name: "Pi", bin: pi, signIn: "Run pi in a terminal on the server, then type /login.", adapter: piAdapter(pi, { env }) },
		{ id: "acp", name: base.ACP_NAME?.trim() || "Custom ACP", bin: base.ACP_COMMAND?.trim() || "", signIn: CUSTOM_ACP_SIGN_IN, adapter: custom },
	];
}

export function createAdapters(options: HarnessOptions = {}): HarnessAdapter[] {
	return harnessEntries(options).map((entry) => entry.adapter);
}
