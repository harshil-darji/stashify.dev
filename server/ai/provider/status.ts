// OWNER: S04 ai-provider. Builds the AiStatus served at GET /api/ai/status.
import type { Ctx } from '../../lib/http';
import type { AiStatus } from '../../../shared/types';
import { webSearchAvailable } from '../../search/index';
import { usageInfo } from '../usage';
import { getProvider, unavailableReason } from './index';

export const AI_STATUS_MESSAGES = {
  disabled: 'AI notes are switched off on this server for now. Your writing still saves as usual.',
  none: 'No AI is set up on this server. Sign in to Claude Code, Codex or Grok on this computer, or add an API key in Settings › AI. Your writing still saves as usual.',
  no_key: 'The AI needs an API key. You can add your own in Settings › AI. Your writing still saves as usual.',
  limit: "You have used this month's AI responses. Your writing still saves as usual.",
} as const;

export function buildAiStatus(ctx: Ctx, userId: string): AiStatus {
  const usage = usageInfo(ctx, userId);
  const reason = unavailableReason(ctx, userId);
  const provider = reason ? null : getProvider(ctx, userId);
  const enabled = !!provider;
  let message: string | null = null;
  if (!enabled) message = AI_STATUS_MESSAGES[reason ?? 'none'];
  else if (usage.remaining !== null && usage.remaining <= 0) message = AI_STATUS_MESSAGES.limit;
  return {
    enabled,
    provider: provider ? provider.name : 'none',
    model: provider ? provider.model : null,
    vision: provider ? provider.vision : false,
    webSearch: enabled && webSearchAvailable(ctx),
    tts: enabled && typeof provider?.speak === 'function',
    message,
    usage,
  };
}
