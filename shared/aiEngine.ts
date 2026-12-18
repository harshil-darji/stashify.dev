// Contracts for the owner's AI engine choice: the server default, their own API key, or their
// own subscription through an official command-line tool installed on the server.
// The command-line tools sign in through their makers' own flows in a terminal; Stashify never
// sees, stores or passes on that sign-in. Only the owner can pick or use a CLI engine.

import { APP_NAME } from './brand';

/**
 * A command-line engine: "cli:" and the id of one of the server's harness adapters, e.g.
 * "cli:claude", "cli:codex", "cli:grok", "cli:gemini". The server keeps the list
 * (server/ai/harness), so adding a tool there adds it here with no contract change.
 */
export type CliEngine = `cli:${string}`;
export type AiEngine = 'server' | 'own_key' | CliEngine;

export const CLI_ENGINE_PREFIX = 'cli:';
const CLI_ENGINE_RE = /^cli:[a-z][a-z0-9-]{0,31}$/;

export function isCliEngine(v: unknown): v is CliEngine {
  return typeof v === 'string' && CLI_ENGINE_RE.test(v);
}

export function cliEngineId(adapterId: string): CliEngine {
  return `${CLI_ENGINE_PREFIX}${adapterId}`;
}

export function adapterIdOf(engine: CliEngine): string {
  return engine.slice(CLI_ENGINE_PREFIX.length);
}

/** Ids saved before the engine list came from the adapters; still read and accepted. */
export const LEGACY_CLI_ENGINES: Readonly<Record<string, CliEngine>> = {
  claude_cli: 'cli:claude',
  codex_cli: 'cli:codex',
  grok_cli: 'cli:grok',
};

/** A saved or sent engine id in today's form (legacy ids mapped), or null when it is none. */
export function normalizeEngine(v: unknown): AiEngine | null {
  if (v === 'server' || v === 'own_key') return v;
  if (typeof v !== 'string') return null;
  const legacy = LEGACY_CLI_ENGINES[v];
  if (legacy) return legacy;
  return isCliEngine(v) ? v : null;
}

export const AI_ENGINE_EXPLAINER =
  `Uses your own subscription through the official command-line tool on this server. ${APP_NAME} never sees your sign-in. Only you can use it.`;

export const AI_ENGINE_MODEL_MAX = 120;

export interface CliEngineModel {
  id: string;
  label: string;
}

export interface CliEngineInfo {
  id: CliEngine;
  /** Plain-text name of the tool (no logos, not part of our own branding). */
  label: string;
  /** The command looked for (CLAUDE_BIN, GEMINI_BIN and so on, else its usual name). */
  command: string;
  installed: boolean;
  /** The tool's version, when it reports one; null when not installed or unreadable. */
  version: string | null;
  /** What the tool says about its own sign-in: true, false, or null when it can't tell. */
  signedIn: boolean | null;
  /** A short, safe reason the tool can't be used right now, or null. */
  problem: string | null;
  /** How the owner signs in, in a terminal on the server (we never run this for them). */
  signIn: string;
  /** Saved model name for this engine; null = the tool's own default. */
  model: string | null;
  /** Models the tool lists, when it lists them. */
  models: CliEngineModel[];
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
  /** Model name per CLI engine (keyed by engine id); null or '' clears it. */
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
