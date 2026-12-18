// OWNER: S04 ai-provider. Frozen exports: getProvider, setProviderOverride.
// Picks the provider for a user:
//   AI_DISABLED=1      -> null (kill switch; writing keeps working, the client shows a calm notice)
//   AI_PROVIDER=mock   -> deterministic MockProvider
//   AI_PROVIDER=openai -> OpenAI-compatible endpoint (OPENAI_BASE_URL, OPENAI_MODEL, OPENAI_API_KEY)
//   AI_PROVIDER=none   -> null, unless the user saved their own key (then OpenAI-compatible with it)
// A user's own key (users.openai_key) always overrides the server key for 'openai'.
// Local servers (Ollama, LM Studio, vLLM) work without a key; api.openai.com needs one.
// The OWNER may instead pick an engine (settings/aiEngine.ts): 'server' ignores their own key,
// and a CLI engine ('cli:claude', 'cli:codex', 'cli:gemini'...) runs their own signed-in tool
// through the harness adapters (cli/, harness/). Nobody else can pick or reach a CLI engine.
// The kill switch (AI_DISABLED) still wins over everything.
import type { Ctx } from '../../lib/http';
import type { AiProvider } from './types';
import type { CliEngine } from '../../../shared/aiEngine';
import { MockProvider } from './mock';
import { OpenAiProvider } from './openai';
import { createCliProvider, DEFAULT_CLI_TIMEOUT_MS, type CliProvider, type CliSetup } from './cli';
import { getOwnAi } from '../../settings/ownAi';
import { cliEngineFor, ownKeyAllowed } from '../../settings/aiEngine';

export type { AiProvider } from './types';
export { ProviderError } from './types';

let override: AiProvider | null | undefined;

/** Tests may inject a fake provider; pass undefined to clear. */
export function setProviderOverride(p: AiProvider | null | undefined): void {
  override = p;
}

/** True when the endpoint is a hosted service that will refuse requests without a key. */
export function keyRequired(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'api.openai.com' || host.endsWith('.openai.azure.com');
  } catch {
    return false;
  }
}

/** The user's own API key, if they saved one in Settings. Never logged. */
export function userApiKey(ctx: Ctx, userId: string | null): string | null {
  if (!userId) return null;
  if (!ownKeyAllowed(ctx, userId)) return null;
  try {
    const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
    const key = row?.openai_key?.trim();
    return key ? key : null;
  } catch {
    return null;
  }
}

/** Why AI is unavailable for this user, or null when a provider exists. */
export function unavailableReason(ctx: Ctx, userId: string | null): 'disabled' | 'none' | 'no_key' | null {
  const ai = ctx.config.ai;
  if (ai.disabled) return 'disabled';
  if (override !== undefined) return override ? null : 'none';
  if (cliEngineFor(ctx, userId)) return null;
  if (ai.provider === 'mock') return null;
  const own = userApiKey(ctx, userId);
  if (ai.provider === 'none' && !own) return 'none';
  if (!own && !ai.apiKey && keyRequired(ai.baseUrl)) return 'no_key';
  return null;
}

/**
 * The provider for this user, or null when AI is unavailable (provider 'none', kill switch,
 * or missing key). Per-user key override (users.openai_key) takes precedence for 'openai'.
 */
export function getProvider(ctx: Ctx, userId: string | null): AiProvider | null {
  const ai = ctx.config.ai;
  if (override !== undefined) return ai.disabled ? null : override;
  if (unavailableReason(ctx, userId)) return null;
  const cli = cliEngineFor(ctx, userId);
  if (cli) return cliProvider(ctx, cli.engine, cli.model);
  const tts = ctx.config.tts.model;
  if (ai.provider === 'mock') return new MockProvider({ delayMs: ai.mockDelayMs, tts: !!tts });
  // A user's own connection (Settings > Profile): their key, and their base URL / model only
  // together with that key, so the server's key never goes to a user-chosen URL.
  const own = userId && ownKeyAllowed(ctx, userId) ? getOwnAi(ctx, userId) : null;
  return new OpenAiProvider({
    baseUrl: own?.baseUrl || ai.baseUrl,
    apiKey: own?.apiKey ?? userApiKey(ctx, userId) ?? ai.apiKey,
    model: (own?.apiKey && own.model) || ai.model,
    vision: ai.vision,
    timeoutMs: ai.timeoutMs,
    ttsModel: tts,
  });
}

/** The tools' setup from the server config: command overrides and the custom ACP agent. */
export function cliSetup(ctx: Ctx): CliSetup {
  const c = ctx.config.aiCli;
  return { bins: c?.bins ?? {}, extraEnv: c?.acpEnv ?? {} };
}

/**
 * A provider for one CLI engine, or null when this server has no such tool. Callers must have
 * checked that the user is the owner.
 */
export function cliProvider(ctx: Ctx, engine: CliEngine, model: string | null): CliProvider | null {
  return createCliProvider(engine, { ...cliSetup(ctx), model, timeoutMs: ctx.config.aiCli?.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS });
}
