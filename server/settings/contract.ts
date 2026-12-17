// OWNER: S14 settings-memory. Contract ADDITIONS for /api/settings that are not (yet) in
// shared/api.ts. Every field here is optional/additive on top of the frozen shapes, so old
// clients keep working. The coordinator may fold these into shared/api.ts later.
import type { SettingsPatch, SettingsResponse } from '../../shared/api';
import type { UsageInfo } from '../../shared/types';

/** The user's own AI connection. The key itself is never sent back, only a short hint. */
export interface OwnAiState {
  hasKey: boolean;
  /** e.g. "…k3Qz" (last 4 characters) when the key is long enough to hint safely, else null. */
  keyHint: string | null;
  /** OpenAI-compatible base URL used with the user's own key; null = the server's endpoint. */
  baseUrl: string | null;
  /** Model used with the user's own key; null = the server's default model. */
  model: string | null;
}

export interface SettingsResponseExt extends SettingsResponse {
  ownAi: OwnAiState;
  /** This month's counted AI responses (informational; never blocks writing). */
  usage: UsageInfo;
  /** What the server uses when the user has no own key (no secrets). */
  serverAi: { provider: 'openai' | 'mock' | 'none'; model: string | null };
}

export interface SettingsPatchExt extends SettingsPatch {
  /** Only accepted together with an own key (in this patch or already saved). null clears. */
  openaiBaseUrl?: string | null;
  /** null clears. */
  openaiModel?: string | null;
}

export const DELETE_ACCOUNT_PATH = '/api/settings/delete-account';
export interface DeleteAccountRequest { email: string }

export const DISPLAY_NAME_MAX = 80;
export const OWN_KEY_MAX = 400;
export const OWN_MODEL_MAX = 120;
export const OWN_BASE_URL_MAX = 300;
