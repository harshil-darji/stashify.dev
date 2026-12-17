// OWNER: S14 settings-memory. Frozen exports: getPrefs, savePrefs.
// prefs_json holds the user's Prefs plus one private key (OWN_AI_KEY, see ownAi.ts) that is
// never part of Prefs and never returned by getPrefs.
import { z } from 'zod';
import type { Ctx } from '../lib/http';
import { badRequest } from '../lib/http';
import { parseJson } from '../db/index';
import { DEFAULT_PREFS, INK_COLORS, type Prefs } from '../../shared/types';

/** One schema per pref, so a stored bad value only resets that one field. */
export const PREF_FIELDS = {
  defaultMode: z.enum(['auto', 'ask']),
  pace: z.enum(['regular', 'slow']),
  placement: z.enum(['both', 'right', 'marks']),
  theme: z.enum(['system', 'light', 'dark']),
  textSize: z.enum(['small', 'regular', 'large']),
  pageWidth: z.number().int().min(560).max(880),
  aiLettering: z.enum(['serif', 'sans']),
  inkColor: z.enum(INK_COLORS),
  voiceName: z.string().trim().min(1).max(100).nullable(),
  voiceSpeed: z.number().min(0.75).max(1.5),
  autoSpeak: z.boolean(),
  webDefault: z.boolean(),
  workspaceSearch: z.boolean(),
} satisfies { [K in keyof Prefs]: z.ZodType<Prefs[K]> };

/** Strict partial: unknown keys and bad values are rejected (400 at the route). */
export const prefsPatchSchema = z.strictObject(PREF_FIELDS).partial();

/** Read every known pref from a raw object, falling back to the default per field. */
export function sanitizePrefs(raw: unknown): Prefs {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PREFS } as Record<string, unknown>;
  for (const [key, schema] of Object.entries(PREF_FIELDS)) {
    if (!(key in src)) continue;
    const r = (schema as z.ZodType).safeParse(src[key]);
    if (r.success) out[key] = r.data;
  }
  return out as unknown as Prefs;
}

/** The raw stored object (prefs + private keys). */
export function readPrefsRaw(ctx: Ctx, userId: string): Record<string, unknown> {
  const row = ctx.db.prepare('SELECT prefs_json FROM users WHERE id = ?').get(userId) as { prefs_json: string } | undefined;
  const raw = parseJson<unknown>(row?.prefs_json, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export function writePrefsRaw(ctx: Ctx, userId: string, raw: Record<string, unknown>): void {
  ctx.db.prepare('UPDATE users SET prefs_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(raw), ctx.now(), userId);
}

export function getPrefs(ctx: Ctx, userId: string): Prefs {
  return sanitizePrefs(readPrefsRaw(ctx, userId));
}

/** Validate + merge a partial prefs object. Throws 400 on any unknown key or bad value. */
export function savePrefs(ctx: Ctx, userId: string, patch: Partial<Prefs>): Prefs {
  const parsed = prefsPatchSchema.safeParse(patch ?? {});
  if (!parsed.success) throw badRequest(describeIssue(parsed.error));
  const raw = readPrefsRaw(ctx, userId);
  const next = { ...sanitizePrefs(raw), ...stripUndefined(parsed.data) };
  writePrefsRaw(ctx, userId, { ...raw, ...next });
  return next;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function describeIssue(err: z.ZodError): string {
  const i = err.issues[0];
  if (!i) return 'That setting is not valid.';
  if (i.code === 'unrecognized_keys') return `Unknown setting: ${i.keys.join(', ')}.`;
  const path = i.path.join('.');
  return path ? `That value for ${path} is not allowed.` : 'That setting is not valid.';
}
