// OWNER: Slice A (auth server). "When to ask for sign-in" and automatic sign-in as the owner.
//
// The mode (instance_settings.sign_in_mode, SIGN_IN_MODE wins):
//   always  everyone signs in (the default, and what an existing install keeps);
//   home    requests from this computer or the home network are the owner without signing in;
//   never   every request is the owner without signing in.
// Owner setup without a password stores 'home'.
//
// Automatic sign-in attaches the owner to one request at a time. It never creates a session or
// sets a cookie, so switching back to 'always' takes effect on the very next request. It only
// ever resolves to the owner account, and it fails closed:
//   - a valid session cookie always wins (a member stays that member);
//   - the Host header must name this computer, a home address or name, PUBLIC_URL's host or a
//     SIGN_IN_TRUSTED_HOSTS entry (against DNS rebinding), in 'home' and 'never' alike;
//   - 'home' also needs a home client address (server/auth/home.ts): any proxy header without
//     TRUST_PROXY means "not home";
//   - a cross-site request is never signed in automatically, except a top-level page load (the
//     same rule SameSite=Lax cookies follow), so another site can't use the owner by embedding
//     or fetching this one.
// Writes still go through the CSRF and Origin guards (server/lib/http.ts, server/lib/origin.ts).
import type { Request, Response } from 'express';
import type { Ctx } from '../lib/http';
import { HttpError } from '../lib/http';
import { getInstanceSetting } from '../settings/instance';
import { resolveGoogle } from './googleConfig';
import { isHomeRequest, isTrustedHost } from './home';
import { ownerId } from './roles';
import { lookupSession, userFromRequestSliding } from './session';
import { getUser, type UserRow } from './users';
import { SIGN_IN_MODES, type SignInMode, type SignInModeState } from '../../shared/auth';

export const SIGN_IN_MODE_KEY = 'sign_in_mode';

const isMode = (v: unknown): v is SignInMode => typeof v === 'string' && (SIGN_IN_MODES as readonly string[]).includes(v);

/** What the owner chose, or 'always' when nothing (or something unreadable) is stored. */
export function storedSignInMode(ctx: Ctx): SignInMode {
  const v = getInstanceSetting(ctx.db, SIGN_IN_MODE_KEY);
  return isMode(v) ? v : 'always';
}

/** True when SIGN_IN_MODE is set, so the stored choice doesn't apply. */
export function signInModeFromEnv(ctx: Ctx): boolean {
  return isMode(ctx.config.signIn?.mode);
}

/** The mode in force: SIGN_IN_MODE, else the stored choice. */
export function signInMode(ctx: Ctx): SignInMode {
  const env = ctx.config.signIn?.mode;
  return isMode(env) ? env : storedSignInMode(ctx);
}

/** The owner can get in without a password: Google is on and linked to them, or email links are on. */
export function hasOtherWayIn(ctx: Ctx, row: Pick<UserRow, 'google_sub'>, opts: { withoutGoogle?: boolean } = {}): boolean {
  if (ctx.config.magicLink) return true;
  return !opts.withoutGoogle && !!row.google_sub && !!resolveGoogle(ctx);
}

/** The owner's row, or null before setup. */
export function ownerRow(ctx: Ctx): UserRow | null {
  const id = ownerId(ctx.db);
  return id ? getUser(ctx.db, id) : null;
}

/**
 * Throws 409 would_lock_out when `mode` would leave the owner no way to sign in: 'always' while
 * they have no password and no other way in.
 */
export function assertOwnerCanSignIn(ctx: Ctx, mode: SignInMode, owner: Pick<UserRow, 'password_hash' | 'google_sub'>, opts: { withoutGoogle?: boolean } = {}): void {
  if (mode !== 'always' || owner.password_hash || hasOtherWayIn(ctx, owner, opts)) return;
  throw new HttpError(409, 'would_lock_out', 'You have no password and no other way to sign in, so everyone would be locked out. Set a password first.');
}

export function signInModeState(ctx: Ctx): SignInModeState {
  const owner = ownerRow(ctx);
  return {
    mode: signInMode(ctx),
    stored: storedSignInMode(ctx),
    fromEnv: signInModeFromEnv(ctx),
    ownerHasPassword: !!owner?.password_hash,
    ownerOtherWayIn: owner ? hasOtherWayIn(ctx, owner) : false,
  };
}

function hostOk(ctx: Ctx, req: Request): boolean {
  return isTrustedHost(req.headers.host, { publicUrl: ctx.config.publicUrl, trustedHosts: ctx.config.signIn?.trustedHosts ?? [] });
}

function homeOk(ctx: Ctx, req: Request): boolean {
  return isHomeRequest({ remoteAddress: req.socket?.remoteAddress, headers: req.headers }, ctx.config.signIn?.trustProxyHeaders === true);
}

/** Cross-site requests are refused, except a top-level page load (like a SameSite=Lax cookie). */
function fetchSiteOk(req: Request): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site === undefined) return true;
  if (typeof site !== 'string') return false;
  const s = site.toLowerCase();
  if (s === 'same-origin' || s === 'same-site' || s === 'none') return true;
  if (s !== 'cross-site') return false;
  const mode = req.headers['sec-fetch-mode'];
  const dest = req.headers['sec-fetch-dest'];
  return (req.method === 'GET' || req.method === 'HEAD') && mode === 'navigate' && (dest === undefined || dest === 'document');
}

/** True when this request would be signed in as the owner under `mode` (owner or not). */
export function qualifiesForAutoSignIn(ctx: Ctx, req: Request, mode: SignInMode = signInMode(ctx)): boolean {
  if (mode === 'always') return false;
  if (!hostOk(ctx, req) || !fetchSiteOk(req)) return false;
  return mode === 'never' || homeOk(ctx, req);
}

/** The owner, when this request is signed in automatically; null otherwise. Never a member. */
export function autoSignInUser(ctx: Ctx, req: Request): UserRow | null {
  if (!qualifiesForAutoSignIn(ctx, req)) return null;
  const owner = ownerRow(ctx);
  return owner && owner.role === 'owner' ? owner : null;
}

/**
 * Owner setup may skip the password when this request would then be signed in automatically:
 * not while SIGN_IN_MODE=always, and (outside SIGN_IN_MODE=never) only from home.
 */
export function setupPasswordOptional(ctx: Ctx, req: Request): boolean {
  const env = ctx.config.signIn?.mode;
  if (env === 'always') return false;
  return qualifiesForAutoSignIn(ctx, req, env === 'never' ? 'never' : 'home');
}

export interface RequestUser { row: UserRow; auto: boolean }

/** Who this request is: its session's user, else the owner by automatic sign-in, else null. */
export function requestUser(ctx: Ctx, req: Request, res?: Response): RequestUser | null {
  const fromSession = res ? userFromRequestSliding(ctx, req, res) : lookupSession(ctx, req)?.row ?? null;
  if (fromSession) return { row: fromSession, auto: false };
  const owner = autoSignInUser(ctx, req);
  return owner ? { row: owner, auto: true } : null;
}
