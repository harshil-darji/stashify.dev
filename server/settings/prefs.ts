// OWNER: S14 settings-memory. Frozen exports: getPrefs, savePrefs.
import type { Ctx } from '../lib/http';
import { parseJson } from '../db/index';
import { DEFAULT_PREFS, type Prefs } from '../../shared/types';

export function getPrefs(ctx: Ctx, userId: string): Prefs {
  const row = ctx.db.prepare('SELECT prefs_json FROM users WHERE id = ?').get(userId) as { prefs_json: string } | undefined;
  return { ...DEFAULT_PREFS, ...parseJson<Partial<Prefs>>(row?.prefs_json, {}) };
}

/** Validate + merge a partial prefs object. TODO(S14): clamp/validate every field. */
export function savePrefs(ctx: Ctx, userId: string, patch: Partial<Prefs>): Prefs {
  const next = { ...getPrefs(ctx, userId), ...patch };
  ctx.db.prepare('UPDATE users SET prefs_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), ctx.now(), userId);
  return next;
}
