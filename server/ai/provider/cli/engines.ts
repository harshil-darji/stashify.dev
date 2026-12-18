// Which command-line AI tools this server can run: the harness adapters vendored from Plush
// (server/ai/harness), each under an engine id "cli:<adapter id>". Nothing here logs in, reads
// credential files or passes tokens around: each tool finds the owner's own sign-in itself.
import { harnessEntries, type HarnessEntry } from '../../harness';
import { adapterIdOf, cliEngineId, isCliEngine, type CliEngine } from '../../../../shared/aiEngine';
import { scrubEnv } from './env';

/** The adapter ids, in the order the settings row lists them. */
export const CLI_ADAPTER_IDS: readonly string[] = harnessEntries({ env: {} }).map((e) => e.id);

/** The command each adapter looks for when no *_BIN overrides it ('' for the custom ACP agent). */
export const CLI_DEFAULT_COMMANDS: Readonly<Record<string, string>> = Object.fromEntries(
  harnessEntries({ env: {} }).map((e) => [e.id, e.bin]),
);

/** The custom ACP agent is configured by ACP_COMMAND / ACP_ARGS / ACP_NAME, not a *_BIN. */
const ACP_KEYS = ['ACP_COMMAND', 'ACP_ARGS', 'ACP_NAME'] as const;

/** The variable that overrides an adapter's command: CLAUDE_BIN, CODEX_BIN, GEMINI_BIN, PI_BIN... */
export function binEnvName(adapterId: string): string {
  return `${adapterId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_BIN`;
}

/** Command overrides by adapter id, read from the server's environment. */
export function binsFromEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of CLI_ADAPTER_IDS) {
    if (id === 'acp') continue;
    const v = env[binEnvName(id)]?.trim();
    if (v) out[id] = v;
  }
  return out;
}

/** The custom ACP agent's settings from the server's environment. */
export function acpEnvFrom(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ACP_KEYS) {
    const v = env[k]?.trim();
    if (v) out[k] = v;
  }
  return out;
}

export interface CliSetup {
  /** Command overrides by adapter id. */
  bins?: Record<string, string>;
  /** Extra settings for the tools (the custom ACP agent's); never Stashify's secrets. */
  extraEnv?: Record<string, string>;
  /** The environment the tools start from; process.env when absent. Secrets are removed either way. */
  env?: NodeJS.ProcessEnv;
}

/** The environment every tool runs and is probed with: the base one, minus Stashify's secrets. */
export function cliEnv(setup: CliSetup = {}): NodeJS.ProcessEnv {
  return scrubEnv({ ...(setup.env ?? process.env), ...setup.extraEnv });
}

/** Every adapter, built on the scrubbed environment. */
export function cliEntries(setup: CliSetup = {}): HarnessEntry[] {
  return harnessEntries({ env: cliEnv(setup), bins: setup.bins });
}

/** The adapter behind an engine id, or null for an id this server doesn't know. */
export function cliEntry(engine: CliEngine, setup: CliSetup = {}): HarnessEntry | null {
  if (!isCliEngine(engine)) return null;
  const id = adapterIdOf(engine);
  return cliEntries(setup).find((e) => e.id === id) ?? null;
}

/** True when this server has an adapter for the engine id. */
export function knownCliEngine(engine: unknown): engine is CliEngine {
  return isCliEngine(engine) && CLI_ADAPTER_IDS.includes(adapterIdOf(engine));
}

/** Every engine id, in order. */
export function cliEngineIds(): CliEngine[] {
  return CLI_ADAPTER_IDS.map(cliEngineId);
}

const AUTH_RE = /not (?:logged|signed) in|please (?:run|use) [^\n]{0,30}login|\/login\b|\blog ?in (?:first|again|required)|login required|unauthori[sz]ed|authenticat(?:e|ion) (?:failed|required|error)|invalid (?:api key|credentials|token)|\b401\b|(?:token|session|credentials?) (?:has |have )?expired|no (?:credentials|auth(?:entication)?) (?:found|configured)/i;

/** True when a failed run's text reads as "you need to sign in". */
export function looksLikeAuthError(text: string): boolean {
  return AUTH_RE.test(text);
}
