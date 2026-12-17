// OWNER: S14 settings-memory. The user's own OpenAI-compatible connection.
// - The key lives in users.openai_key (S04 reads it as the per-user override). It is never
//   returned to the client: only hasKey + a 4-character hint.
// - Base URL and model live in prefs_json under OWN_AI_KEY (never part of Prefs).
// - SAFETY: a user-chosen base URL is only ever paired with the user's OWN key. The server's
//   key must never be sent to a URL a user picked, so getOwnAi() returns null without a key,
//   and clearing the key clears the URL and model too.
import type { Ctx } from '../lib/http';
import { badRequest } from '../lib/http';
import { readPrefsRaw, writePrefsRaw } from './prefs';
import { OWN_BASE_URL_MAX, OWN_KEY_MAX, OWN_MODEL_MAX, type OwnAiState } from './contract';

export const OWN_AI_KEY = '_ownAi';

interface StoredOwnAi { baseUrl?: string | null; model?: string | null }

/** Resolved own connection for the provider (S04), or null when the user has no own key. */
export interface OwnAi { apiKey: string; baseUrl: string | null; model: string | null }

export function getOwnAi(ctx: Ctx, userId: string): OwnAi | null {
  const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  const apiKey = row?.openai_key ?? null;
  if (!apiKey) return null;
  const s = storedOwnAi(ctx, userId);
  return { apiKey, baseUrl: s.baseUrl ?? null, model: s.model ?? null };
}

function storedOwnAi(ctx: Ctx, userId: string): StoredOwnAi {
  const v = readPrefsRaw(ctx, userId)[OWN_AI_KEY];
  return v && typeof v === 'object' ? (v as StoredOwnAi) : {};
}

/** Safe description for the client: never the key itself. */
export function ownAiState(ctx: Ctx, userId: string): OwnAiState {
  const own = getOwnAi(ctx, userId);
  if (!own) return { hasKey: false, keyHint: null, baseUrl: null, model: null };
  return { hasKey: true, keyHint: keyHint(own.apiKey), baseUrl: own.baseUrl, model: own.model };
}

/** Last 4 characters, only when the key is long enough that 4 characters reveal little. */
export function keyHint(key: string): string | null {
  return key.length >= 16 ? `…${key.slice(-4)}` : null;
}

export function validateOwnKey(v: unknown): string {
  if (typeof v !== 'string') throw badRequest('The key must be text.');
  const k = v.trim();
  if (!k) throw badRequest('The key is empty.');
  if (k.length > OWN_KEY_MAX) throw badRequest('That key is too long.');
  if (/\s/.test(k) || /[^\x21-\x7e]/.test(k)) throw badRequest('The key has characters a key would not have.');
  return k;
}

export function validateModel(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') throw badRequest('The model name must be text.');
  const m = v.trim();
  if (!m) return null;
  if (m.length > OWN_MODEL_MAX || /[\x00-\x1f]/.test(m)) throw badRequest('That model name is not valid.');
  return m;
}

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[.*\])$/i;

/**
 * An http(s) URL without credentials, query or fragment. In production it must be https and
 * not a loopback/private/link-local host, so a user can't point the server at its own network.
 */
export function validateBaseUrl(v: unknown, production: boolean): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') throw badRequest('The address must be text.');
  const s = v.trim();
  if (!s) return null;
  if (s.length > OWN_BASE_URL_MAX) throw badRequest('That address is too long.');
  let u: URL;
  try { u = new URL(s); } catch { throw badRequest('That address is not a valid URL.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw badRequest('Use an http or https address.');
  if (u.username || u.password) throw badRequest('Leave sign-in details out of the address; use the key field.');
  if (u.search || u.hash) throw badRequest('Leave query strings out of the address.');
  if (production) {
    if (u.protocol !== 'https:') throw badRequest('Use an https address.');
    if (PRIVATE_HOST.test(u.hostname)) throw badRequest('That address points at a private network.');
  }
  return u.toString().replace(/\/+$/, '');
}

/**
 * Apply key / URL / model changes. `key`: undefined = unchanged, null = clear (also clears
 * URL and model), string = set. URL/model changes need a key (saved or in this same patch).
 */
export function updateOwnAi(
  ctx: Ctx,
  userId: string,
  p: { key?: string | null; baseUrl?: string | null; model?: string | null },
): void {
  if (p.key === undefined && p.baseUrl === undefined && p.model === undefined) return;
  const production = ctx.config.env === 'production';
  const key = p.key === undefined ? undefined : p.key === null ? null : validateOwnKey(p.key);
  const baseUrl = p.baseUrl === undefined ? undefined : validateBaseUrl(p.baseUrl, production);
  const model = p.model === undefined ? undefined : validateModel(p.model);

  const current = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  const willHaveKey = key === undefined ? Boolean(current?.openai_key) : key !== null;
  if (!willHaveKey && ((baseUrl ?? null) !== null || (model ?? null) !== null)) {
    throw badRequest('Add your own key first. A custom address or model is only used with your own key.');
  }

  if (key !== undefined) {
    ctx.db.prepare('UPDATE users SET openai_key = ?, updated_at = ? WHERE id = ?').run(key, ctx.now(), userId);
  }
  const raw = readPrefsRaw(ctx, userId);
  const stored = storedOwnAi(ctx, userId);
  let next: StoredOwnAi = { ...stored };
  if (key === null) next = {};
  if (baseUrl !== undefined) next.baseUrl = baseUrl;
  if (model !== undefined) next.model = model;
  const cleaned: StoredOwnAi = {};
  if (next.baseUrl) cleaned.baseUrl = next.baseUrl;
  if (next.model) cleaned.model = next.model;
  if (cleaned.baseUrl || cleaned.model) raw[OWN_AI_KEY] = cleaned;
  else delete raw[OWN_AI_KEY];
  writePrefsRaw(ctx, userId, raw);
}
