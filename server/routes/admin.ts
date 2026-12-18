// OWNER: Slice A (auth server). Owner only: /api/admin/* (requireOwner → 403 owner_only).
// Sign-up policy, when to ask for sign-in, the Google client (secret sealed at rest, never
// returned), invites, members.
import { Router } from 'express';
import { currentUser, badRequest, notFound, HttpError, type Ctx } from '../lib/http';
import { requireOwner } from '../auth/roles';
import { normalizeEmail } from '../auth/magic';
import { SIGNUPS_KEY, signupPolicy, storedSignups } from '../auth/accounts';
import { clearGoogleClient, googleClientState, saveGoogleClient } from '../auth/googleConfig';
import { createInvite, deleteInvite, listInvites } from '../auth/invites';
import { setInstanceSetting } from '../settings/instance';
import { SIGN_IN_MODE_KEY, assertOwnerCanSignIn, ownerRow, signInMode, signInModeFromEnv, signInModeState } from '../auth/autoSignIn';
import {
  AUTH_ROUTES,
  type AccessPatch, type AccessSettings, type CreateInviteRequest, type CreateInviteResponse,
  type GoogleClientPut, type MemberSummary, type Role, SIGN_IN_MODES, type SignInMode,
} from '../../shared/auth';

function members(ctx: Ctx): MemberSummary[] {
  const rows = ctx.db.prepare(
    "SELECT id, email, display_name, role, created_at, password_hash IS NOT NULL AS has_pw FROM users ORDER BY role = 'owner' DESC, created_at, id",
  ).all() as { id: string; email: string; display_name: string | null; role: Role; created_at: number; has_pw: number }[];
  return rows.map((r) => ({ id: r.id, email: r.email, displayName: r.display_name, role: r.role, createdAt: r.created_at, hasPassword: !!r.has_pw }));
}

export function accessSettings(ctx: Ctx): AccessSettings {
  return {
    signups: signupPolicy(ctx),
    storedSignups: storedSignups(ctx),
    signupsForcedOpen: ctx.config.devLogin,
    google: googleClientState(ctx),
    invites: listInvites(ctx),
    members: members(ctx),
    signIn: signInModeState(ctx),
  };
}

function googleEnvError(): HttpError {
  return new HttpError(409, 'google_env', 'Google sign-in is set by GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server, so it can’t be changed here.');
}

export function adminRouter(ctx: Ctx): Router {
  const r = Router();
  // Scoped to /api/admin so the guard never touches routers mounted after this one.
  r.use('/api/admin', requireOwner(ctx));
  r.use('/api/admin', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  r.get(AUTH_ROUTES.access, (_req, res) => {
    res.json(accessSettings(ctx));
  });

  r.patch(AUTH_ROUTES.access, (req, res) => {
    const { signups, signInMode: mode, confirmNever } = (req.body ?? {}) as Partial<AccessPatch>;
    if (signups === undefined && mode === undefined) throw badRequest('Send signups or signInMode.');
    if (signups !== undefined && signups !== 'open' && signups !== 'invite') throw badRequest("signups must be 'open' or 'invite'.");
    if (mode !== undefined) {
      if (!(SIGN_IN_MODES as readonly unknown[]).includes(mode)) throw badRequest("signInMode must be 'always', 'home' or 'never'.");
      if (signInModeFromEnv(ctx)) {
        throw new HttpError(409, 'sign_in_mode_env', 'When to ask for sign-in is set by SIGN_IN_MODE on the server, so it can’t be changed here.');
      }
      if (mode === 'never' && confirmNever !== true) {
        throw new HttpError(400, 'confirm_required', 'Confirm that anyone who can open this address will be signed in as you.');
      }
      const owner = ownerRow(ctx);
      if (owner) assertOwnerCanSignIn(ctx, mode as SignInMode, owner);
    }
    if (signups !== undefined) setInstanceSetting(ctx.db, SIGNUPS_KEY, signups, ctx.now());
    if (mode !== undefined) setInstanceSetting(ctx.db, SIGN_IN_MODE_KEY, mode, ctx.now());
    res.json(accessSettings(ctx));
  });

  r.put(AUTH_ROUTES.googleClient, (req, res) => {
    if (ctx.config.google) throw googleEnvError();
    const body = (req.body ?? {}) as Partial<GoogleClientPut>;
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    if (!clientId || clientId.length > 200 || /\s/.test(clientId)) throw badRequest('Paste the client ID from Google Cloud (up to 200 characters).');
    if (!clientSecret || clientSecret.length > 512 || /\s/.test(clientSecret)) throw badRequest('Paste the client secret from Google Cloud (up to 512 characters).');
    saveGoogleClient(ctx, clientId, clientSecret);
    res.json(accessSettings(ctx));
  });

  r.delete(AUTH_ROUTES.googleClient, (_req, res) => {
    if (ctx.config.google) throw googleEnvError();
    // Removing Google must not leave a password-less owner with no way back in.
    const owner = ownerRow(ctx);
    if (owner) assertOwnerCanSignIn(ctx, signInMode(ctx), owner, { withoutGoogle: true });
    clearGoogleClient(ctx);
    res.json(accessSettings(ctx));
  });

  r.post(AUTH_ROUTES.invites, (req, res) => {
    const owner = currentUser(res);
    const { email: rawEmail } = (req.body ?? {}) as Partial<CreateInviteRequest>;
    let email: string | null = null;
    if (rawEmail !== undefined && rawEmail !== null && rawEmail !== '') {
      email = normalizeEmail(rawEmail);
      if (!email) throw badRequest('Enter a valid email address, or leave it empty.');
    }
    const { invite, url } = createInvite(ctx, owner.id, email);
    const body: CreateInviteResponse = { invite, url };
    res.status(201).json(body);
  });

  r.delete(AUTH_ROUTES.inviteItem(':id'), (req, res) => {
    if (!deleteInvite(ctx.db, String(req.params.id))) throw notFound('No such invite.');
    res.status(204).end();
  });

  return r;
}
