// OWNER: Slice A (auth server). Who may create an account, and account creation itself.
//
// Sign-up policy (instance_settings.signups):
//   - 'open' whenever dev login is on (anyone can already sign in as anyone);
//   - else the stored value;
//   - else 'invite' in production and 'open' elsewhere.
// The first account is always allowed (it becomes the owner through the DB trigger). After
// that, a new account needs an open policy or a valid invite. Existing accounts are never
// affected: every path only gates the create step.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { DB } from '../db/index';
import { tx } from '../db/index';
import { HttpError, type Ctx } from '../lib/http';
import { getInstanceSetting } from '../settings/instance';
import { findOrCreateUserByEmail, findUserByEmail, getUser, type UserRow } from './users';
import { consumeInvite, hashInviteToken, inviteUsable, readInviteToken } from './invites';
import type { SignupPolicy } from '../../shared/auth';

export const SIGNUPS_KEY = 'signups';

const isPolicy = (v: unknown): v is SignupPolicy => v === 'open' || v === 'invite';

/** The policy used when the owner never chose one. */
export function defaultSignups(ctx: Ctx): SignupPolicy {
  return ctx.config.env === 'production' ? 'invite' : 'open';
}

/** What the owner chose (or the default), ignoring dev login. */
export function storedSignups(ctx: Ctx): SignupPolicy {
  const v = getInstanceSetting(ctx.db, SIGNUPS_KEY);
  return isPolicy(v) ? v : defaultSignups(ctx);
}

/** The policy in force right now. */
export function signupPolicy(ctx: Ctx): SignupPolicy {
  if (ctx.config.devLogin) return 'open';
  return storedSignups(ctx);
}

export function userCount(db: DB): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
}

export function needsSetup(ctx: Ctx): boolean {
  return userCount(ctx.db) === 0;
}

/** An invite as it reaches the server: the raw token (sign-up form) or its hash (stored on a link or state). */
export interface InviteRef { token?: unknown; hash?: string | null }

function inviteHashOf(ref: InviteRef | undefined): string | null {
  if (!ref) return null;
  if (typeof ref.hash === 'string' && ref.hash) return ref.hash;
  const token = readInviteToken(ref.token);
  return token ? hashInviteToken(token) : null;
}

/** True when a raw or hashed invite was offered at all (even a malformed one). */
const offered = (ref: InviteRef | undefined): boolean =>
  !!ref && ((typeof ref.hash === 'string' && !!ref.hash) || (ref.token !== undefined && ref.token !== null && ref.token !== ''));

/**
 * Throws 403 signups_closed / invite_invalid when `email` may not get a new account.
 * Returns the hash of the invite to spend when one was offered and is valid, else null.
 */
export function assertMayCreateAccount(ctx: Ctx, email: string, invite?: InviteRef): string | null {
  if (userCount(ctx.db) === 0) return null;
  const hash = inviteHashOf(invite);
  const valid = !!hash && inviteUsable(ctx, hash, email);
  if (valid) return hash;
  if (signupPolicy(ctx) === 'open') return null;
  if (offered(invite)) throw new HttpError(403, 'invite_invalid', 'This invite link is no longer valid. Ask for a new one.');
  throw new HttpError(403, 'signups_closed', 'Sign-ups are closed here. Ask the owner for an invite.');
}

/** True when `email` could get a new account now (no throw). */
export function mayCreateAccount(ctx: Ctx, email: string, invite?: InviteRef): boolean {
  try {
    assertMayCreateAccount(ctx, email, invite);
    return true;
  } catch (e) {
    if (e instanceof HttpError) return false;
    throw e;
  }
}

export interface NewAccount {
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  googleSub?: string | null;
  /** Already hashed (hashing is async; this runs inside a synchronous transaction). */
  passwordHash?: string | null;
  invite?: InviteRef;
}

/**
 * Create an account under the sign-up policy, atomically: the check, the insert and spending
 * the invite happen in one transaction. 409 account_exists when the email is taken.
 */
export function createAccount(ctx: Ctx, a: NewAccount): { user: UserRow; invited: boolean } {
  return tx(ctx.db, () => {
    const inviteHash = assertMayCreateAccount(ctx, a.email, a.invite);
    if (findUserByEmail(ctx.db, a.email)) throw new HttpError(409, 'account_exists', 'An account with this email already exists. Sign in instead.');
    const now = ctx.now();
    const row = findOrCreateUserByEmail(ctx.db, a.email, now, { name: a.name ?? null, avatarUrl: a.avatarUrl ?? null });
    if (a.googleSub) ctx.db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(a.googleSub, row.id);
    if (a.passwordHash) {
      ctx.db.prepare('UPDATE users SET password_hash = ?, password_updated_at = ? WHERE id = ?').run(a.passwordHash, now, row.id);
    }
    if (inviteHash && !consumeInvite(ctx.db, inviteHash, row.id, now)) {
      throw new HttpError(403, 'invite_invalid', 'This invite link is no longer valid. Ask for a new one.');
    }
    return { user: getUser(ctx.db, row.id)!, invited: !!inviteHash };
  });
}

/** Find the account for `email`, or create one under the sign-up policy (magic links). */
export function findOrCreateGated(ctx: Ctx, email: string, invite?: InviteRef): UserRow {
  const existing = findUserByEmail(ctx.db, email);
  if (existing) return existing;
  return createAccount(ctx, { email, invite }).user;
}

/** Constant-time check of OWNER_SETUP_TOKEN. True when no token is configured. */
export function setupTokenOk(ctx: Ctx, given: unknown): boolean {
  const want = ctx.config.ownerSetupToken;
  if (!want) return true;
  if (typeof given !== 'string' || !given || given.length > 1024) return false;
  const a = createHash('sha256').update(given.trim()).digest();
  const b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b);
}

/**
 * Create the owner on a fresh install, with a password or (passwordHash null) without one.
 * 409 already_set_up once any account exists.
 */
export function setupOwner(ctx: Ctx, o: { email: string; passwordHash: string | null; displayName: string | null }): UserRow {
  return tx(ctx.db, () => {
    if (userCount(ctx.db) > 0) throw new HttpError(409, 'already_set_up', 'This site is already set up. Sign in instead.');
    const now = ctx.now();
    const row = findOrCreateUserByEmail(ctx.db, o.email, now, { name: o.displayName });
    if (o.passwordHash) ctx.db.prepare('UPDATE users SET password_hash = ?, password_updated_at = ? WHERE id = ?').run(o.passwordHash, now, row.id);
    return getUser(ctx.db, row.id)!;
  });
}
