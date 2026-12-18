// OWNER: S14 settings-memory.
//   GET   /api/settings                 -> SettingsResponseExt
//   PATCH /api/settings                 SettingsPatchExt -> SettingsResponseExt (400 on any bad value)
//   POST  /api/settings/delete-account  {email} (must match) -> {ok:true}, cookie cleared
//                                       (409 owner_has_members leaves the session alone)
import { Router } from 'express';
import { z } from 'zod';
import type { Ctx } from '../lib/http';
import { badRequest, currentUser, h } from '../lib/http';
import { ROUTES } from '../../shared/api';
import type { Prefs } from '../../shared/types';
import { tx } from '../db/index';
import { getUser } from '../auth/users';
import { endSession } from '../auth/session';
import { usageInfo } from '../ai/usage';
import { getPrefs, savePrefs, describeIssue } from '../settings/prefs';
import { ownAiState, updateOwnAi } from '../settings/ownAi';
import { assertMayDeleteAccount, deleteAccount } from '../settings/account';
import { DELETE_ACCOUNT_PATH, DISPLAY_NAME_MAX, type SettingsResponseExt } from '../settings/contract';

const patchSchema = z.strictObject({
  displayName: z.string().max(DISPLAY_NAME_MAX * 2).nullable().optional(),
  // Prefs are validated field by field in savePrefs (strict, 400 on unknown keys).
  prefs: z.record(z.string(), z.unknown()).optional(),
  onboarded: z.boolean().optional(),
  openaiKey: z.string().nullable().optional(),
  openaiBaseUrl: z.string().nullable().optional(),
  openaiModel: z.string().nullable().optional(),
});

function cleanDisplayName(v: string | null): string | null {
  if (v === null) return null;
  const s = v.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length > DISPLAY_NAME_MAX) throw badRequest(`Keep your name under ${DISPLAY_NAME_MAX} characters.`);
  return s || null;
}

export function buildSettingsResponse(ctx: Ctx, userId: string): SettingsResponseExt {
  const row = getUser(ctx.db, userId);
  if (!row) throw badRequest('No such account.');
  return {
    profile: { displayName: row.display_name, email: row.email, avatarUrl: row.avatar_url },
    prefs: getPrefs(ctx, userId),
    onboarded: row.onboarded === 1,
    hasOwnKey: Boolean(row.openai_key),
    ownAi: ownAiState(ctx, userId),
    usage: usageInfo(ctx, userId),
    serverAi: {
      provider: ctx.config.ai.disabled ? 'none' : ctx.config.ai.provider,
      model: ctx.config.ai.provider === 'none' ? null : ctx.config.ai.model,
    },
  };
}

export function settingsRouter(ctx: Ctx): Router {
  const r = Router();

  r.get(ROUTES.settings, h((_req, res) => {
    res.json(buildSettingsResponse(ctx, currentUser(res).id));
  }));

  r.patch(ROUTES.settings, h((req, res) => {
    const userId = currentUser(res).id;
    const parsed = patchSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(describeIssue(parsed.error));
    const b = parsed.data;
    // One transaction: a bad field anywhere changes nothing.
    const displayName = b.displayName === undefined ? undefined : cleanDisplayName(b.displayName);
    tx(ctx.db, () => {
      if (b.prefs !== undefined) savePrefs(ctx, userId, b.prefs as Partial<Prefs>);
      if (displayName !== undefined) {
        ctx.db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(displayName, ctx.now(), userId);
      }
      if (b.onboarded !== undefined) {
        ctx.db.prepare('UPDATE users SET onboarded = ?, updated_at = ? WHERE id = ?').run(b.onboarded ? 1 : 0, ctx.now(), userId);
      }
      updateOwnAi(ctx, userId, { key: b.openaiKey, baseUrl: b.openaiBaseUrl, model: b.openaiModel });
    });
    res.json(buildSettingsResponse(ctx, userId));
  }));

  r.post(DELETE_ACCOUNT_PATH, h((req, res) => {
    const user = currentUser(res);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email !== user.email.trim().toLowerCase()) {
      throw badRequest('Type the email address of this account to confirm.');
    }
    // Refuse before signing out, so a blocked owner stays signed in.
    assertMayDeleteAccount(ctx, user.id);
    endSession(ctx, req, res);
    deleteAccount(ctx, user.id);
    res.json({ ok: true });
  }));

  return r;
}
