// Contracts for the owner's AI engine choice: the server default, their own API key, or their
// own subscription through an official command-line tool installed on the server.
// The command-line tools sign in through their makers' own flows in a terminal; Stashify never
// sees, stores or passes on that sign-in. Only the owner can pick or use a CLI engine.

import { APP_NAME } from './brand';

export const CLI_ENGINES = ['claude_cli', 'codex_cli', 'grok_cli'] as const;
export type CliEngine = (typeof CLI_ENGINES)[number];

export const AI_ENGINES = ['server', 'own_key', ...CLI_ENGINES] as const;
export type AiEngine = (typeof AI_ENGINES)[number];

export function isCliEngine(v: unknown): v is CliEngine {
  return typeof v === 'string' && (CLI_ENGINES as readonly string[]).includes(v);
}

/** Plain-text names of the tools (no logos, not part of our own branding). */
export const CLI_ENGINE_LABELS: Record<CliEngine, string> = {
  claude_cli: 'Claude Code',
  codex_cli: 'Codex',
  grok_cli: 'Grok CLI',
};

/** The command each tool is usually installed as. */
export const CLI_ENGINE_COMMANDS: Record<CliEngine, string> = {
  claude_cli: 'claude',
  codex_cli: 'codex',
  grok_cli: 'grok',
};

/** How the owner signs in, in a terminal on the server (we never run these for them). */
export const CLI_SIGN_IN_STEPS: Record<CliEngine, string> = {
  claude_cli: 'Run claude in a terminal on the server, then type /login.',
  codex_cli: 'Run codex login in a terminal on the server.',
  grok_cli: 'Run grok login in a terminal on the server.',
};

export const AI_ENGINE_EXPLAINER =
  `Uses your own subscription through the official command-line tool on this server. ${APP_NAME} never sees your sign-in. Only you can use it.`;

export const AI_ENGINE_MODEL_MAX = 120;

export interface CliEngineInfo {
  id: CliEngine;
  label: string;
  /** The command looked for (CLAUDE_BIN / CODEX_BIN / GROK_BIN, else the default name). */
  command: string;
  installed: boolean;
  /** First line of `--version`, trimmed; null when not installed or unreadable. */
  version: string | null;
  signIn: string;
  /** Saved model name for this engine; null = the tool's own default. */
  model: string | null;
}

export interface AiEngineState {
  engine: AiEngine;
  /** True when the owner saved their own API key (Settings › Profile). */
  hasOwnKey: boolean;
  /** True while sign-in is set to "never": the command-line engines don't run then. */
  cliPaused: boolean;
  engines: CliEngineInfo[];
}

export interface AiEnginePatch {
  engine?: AiEngine;
  /** Model name per CLI engine; null or '' clears it. */
  models?: Partial<Record<CliEngine, string | null>>;
}

export interface AiEngineTestRequest {
  engine: CliEngine;
  /** Optional model to try; defaults to the saved one. */
  model?: string | null;
}

export interface AiEngineTestResponse {
  ok: boolean;
  /** The tool's reply (trimmed, short) when ok. */
  reply: string | null;
  /** A short, safe reason when not ok. */
  message: string | null;
  ms: number;
}

export const AI_ENGINE_ROUTES = {
  /** GET -> AiEngineState; PATCH AiEnginePatch -> AiEngineState. Owner only. */
  engine: '/api/admin/ai-engine',
  /** POST AiEngineTestRequest -> AiEngineTestResponse. Owner only. */
  test: '/api/admin/ai-engine/test',
} as const;
