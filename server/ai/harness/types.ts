// The harness contract, trimmed from Plush's protocol package (packages/protocol/src/index.ts,
// Apache-2.0, by the same owner). Only what Stashify's text-only turns need: no bots, avatars,
// sandboxes, browser or connector MCP endpoints, teams or routines.

/** Adapter id, e.g. "claude", "codex", "grok", "gemini", "pi", "acp". */
export type HarnessId = string;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Model {
	id: string;
	label: string;
	efforts: Effort[];
	isDefault: boolean;
}

/** What detect() reports per CLI. */
export interface Harness {
	id: HarnessId;
	name: string;
	installed: boolean;
	version: string | null;
	/** null when the CLI gives no cheap way to tell. */
	signedIn: boolean | null;
	models: Model[];
	/** Why the harness is unusable, if it is. */
	problem: string | null;
}

/**
 * One harness permission request.
 * `input` is the tool's raw arguments, unchanged.
 */
export interface HarnessPermissionRequest {
	kind: string;
	title: string;
	toolName: string;
	input: unknown;
	/** The tool's own safety claim. Shown, never trusted. */
	toolClaim?: string | null;
}

/** A question from an agent's own ask tool. */
export interface HarnessQuestion {
	question: string;
	/** Option labels. */
	options: string[];
}

/**
 * allow-once runs this call only. reject refuses it. allow is allow-once and deny is reject,
 * so a two-way caller can share this callback. Stashify always rejects.
 */
export type PermissionDecision =
	| "allow-once"
	| "always-allow"
	| "reject"
	| "allow"
	| "deny";

/** What a harness adapter yields for one turn. */
export type TurnEvent =
	| { type: "session"; sessionId: string }
	/** Streamed text may be replaced: `text.done` wins even when empty. */
	| { type: "text.revisable" }
	| { type: "text.delta"; text: string; id?: string }
	| { type: "text.done"; text: string }
	| { type: "tool.started"; id: string; name?: string; detail?: string }
	| {
			type: "tool.finished";
			id: string;
			name?: string;
			status?: "done" | "error";
			detail?: string;
	  }
	| ({ type: "permission.request" } & HarnessPermissionRequest)
	| { type: "cancelled"; message: string }
	| { type: "error"; message: string }
	| { type: "done" };

/** The few bot settings a turn reads (Plush's Bot, trimmed). */
export interface HarnessBot {
	id: string;
	/** Extra system instructions; empty for none. */
	instructions: string;
	/** null or "" = the CLI's own default. */
	model: string | null;
	effort: Effort | null;
}

export interface TurnInput {
	/** A reply that must not take actions: every adapter runs without tools. */
	textOnly?: boolean;
	/**
	 * A web search turn (Stashify addition): the only tool left is the CLI's own web search.
	 * Only adapters whose `webSearch` is true read it; send it together with textOnly, so an
	 * adapter that doesn't know it still runs with no tools at all. Each permission ask still
	 * goes to decide(), which should approve the web search tool alone.
	 */
	webSearchOnly?: boolean;
	/** Ask the CLI not to keep this session on disk where it can. */
	ephemeral?: boolean;
	bot: HarnessBot;
	prompt: string;
	/** Resume this harness session when set. */
	sessionId: string | null;
	/** The working directory for the CLI. */
	cwd: string;
	signal: AbortSignal;
	/** The child's environment; process.env when absent. */
	env?: NodeJS.ProcessEnv;
	/**
	 * Answers one permission request. Absent means reject.
	 * On Grok, reject cancels the rest of the turn.
	 */
	decide?: (
		request: HarnessPermissionRequest,
	) => Promise<PermissionDecision> | PermissionDecision;
	/**
	 * Shows one question and waits for the answer text.
	 * Null means no answer came. Absent means null.
	 */
	ask?: (question: HarnessQuestion) => Promise<string | null>;
}

export interface HarnessAdapter {
	id: HarnessId;
	/**
	 * Stashify addition: the CLI has its own web search tool and honours
	 * TurnInput.webSearchOnly, reporting each search as a tool event named "web_search".
	 */
	webSearch?: boolean;
	detect(): Promise<Harness>;
	runTurn(input: TurnInput): AsyncIterable<TurnEvent>;
}
