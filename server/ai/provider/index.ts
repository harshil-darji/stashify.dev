// OWNER: S04 ai-provider. Frozen exports: getProvider, setProviderOverride.
// Planner stub: returns null (AI unavailable) until S04 lands the openai + mock providers.
import type { Ctx } from '../../lib/http';
import type { AiProvider } from './types';

let override: AiProvider | null | undefined;

/** Tests may inject a fake provider; pass undefined to clear. */
export function setProviderOverride(p: AiProvider | null | undefined): void {
  override = p;
}

/**
 * The provider for this user, or null when AI is unavailable (provider 'none', kill switch,
 * or missing key). Per-user key override (users.openai_key) takes precedence for 'openai'.
 */
export function getProvider(ctx: Ctx, _userId: string | null): AiProvider | null {
  if (override !== undefined) return override;
  if (ctx.config.ai.disabled || ctx.config.ai.provider === 'none') return null;
  return null; // TODO(S04): openai.ts / mock.ts
}
