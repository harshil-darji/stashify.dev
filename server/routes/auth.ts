// OWNER: S02 auth (extended by Slice A). Public auth routes: me, owner setup, password sign-in
// and sign-up, pairing codes, invite lookup, dev-login, magic link, Google OAuth, sign-out.
import { Router, type Request, type Response } from 'express';
import type { Ctx } from '../lib/http';
import { h, badRequest, HttpError } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { ROUTES, PAGES, type DevLoginRequest, type MagicRequest, type MagicResponse, type MeResponse } from '../../shared/api';
import { clearStaleCookie, startSession, endSession, sweepExpired } from '../auth/session';
import { SIGN_IN_MODE_KEY, requestUser, setupPasswordOptional, signInMode } from '../auth/autoSignIn';
import { setInstanceSetting } from '../settings/instance';
import { findOrCreateUserByEmail, findUserByEmail, getUser, rowToUser, type UserRow } from '../auth/users';
import { normalizeEmail, createMagicLink, magicLinkUrl, consumeMagicLink } from '../auth/magic';
import { getMailer, magicLinkEmail } from '../auth/mailer';
import { beginGoogleSignIn, completeGoogleSignIn, consumeState, GoogleAuthError, type KeyResolver } from '../auth/google';
import { resolveGoogle } from '../auth/googleConfig';
import {
  assertMayCreateAccount, createAccount, findOrCreateGated, mayCreateAccount, needsSetup, setupOwner, setupTokenOk, signupPolicy,
} from '../auth/accounts';
import { hashInviteToken, inviteInfo, readInviteToken } from '../auth/invites';
import { DUMMY_HASH, hashPassword, readPasswordInput, validatePassword, verifyPassword } from '../auth/password';
import { redeemPairingCode } from '../auth/pairing';
import { Throttle } from '../auth/throttle';
import {
  AUTH_ROUTES, LOGIN_LOCK_MS, LOGIN_MAX_FAILURES,
  type AuthState, type AuthUserResponse, type PairRedeemRequest, type PasswordSignInRequest,
  type PasswordSignUpRequest, type SetupRequest,
} from '../../shared/auth';

const WINDOW_MS = 15 * 60_000;

export interface AuthRouterOptions {
  /** Tests: resolve id_token signing keys without the JWKS fetch. */
  googleKeys?: KeyResolver;
}

function signinError(code: 'link' | 'google' | 'closed'): string {
  return `${PAGES.signin}?error=${code}`;
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
}

const PAIR_WINDOW_MS = 10 * 60_000;
/** AUTH_ROUTES.invite(token) without its query. */
const INVITE_PATH = AUTH_ROUTES.invite('').split('?')[0];

/** Optional display name from a request body: trimmed, ≤ 120 chars, null when blank. */
function readDisplayName(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > 120) throw badRequest('Name is too long.');
  return v.trim() || null;
}

function lockedError(retryAfterMs: number): HttpError {
  return new HttpError(429, 'locked', 'Too many wrong tries. Wait a few minutes and try again.', { retryAfterMs });
}

export function authRouter(ctx: Ctx, opts: AuthRouterOptions = {}): Router {
  const r = Router();
  const providers = () => ({ google: !!resolveGoogle(ctx), magicLink: ctx.config.magicLink, dev: ctx.config.devLogin });
  const authState = (req: Request, row: UserRow | null, auto = false): AuthState => ({
    needsSetup: needsSetup(ctx),
    setupNeedsToken: !!ctx.config.ownerSetupToken,
    signups: signupPolicy(ctx),
    password: true,
    pairing: true,
    role: row ? row.role : null,
    hasPassword: row ? !!row.password_hash : null,
    signInMode: signInMode(ctx),
    autoSignIn: auto,
    passwordOptional: setupPasswordOptional(ctx, req),
  });
  // Password sign-in: 5 misses per email+IP lock that pair for 5 minutes; 20 misses per email
  // from anywhere lock the email for 15 minutes. Pairing: 100 misses in 10 minutes from anyone
  // lock redemption for everyone (a guessing run against the 10^8 code space).
  const pwPair = new Throttle({ max: LOGIN_MAX_FAILURES, windowMs: WINDOW_MS, lockMs: LOGIN_LOCK_MS, now: () => ctx.now() });
  const pwEmail = new Throttle({ max: 20, windowMs: WINDOW_MS, lockMs: WINDOW_MS, now: () => ctx.now() });
  const pairGlobal = new Throttle({ max: 100, windowMs: PAIR_WINDOW_MS, lockMs: PAIR_WINDOW_MS, now: () => ctx.now() });
  // With dev-login on, anyone can already sign in as any address, so returning the link leaks
  // nothing more; this lets the production-mode e2e server (ENABLE_DEV_LOGIN=1) use it too.
  const exposeLink = () => ctx.config.exposeMagicLink || ctx.config.devLogin;

  const magicEnabled = (_req: Request, _res: Response, next: () => void) => {
    if (!ctx.config.magicLink) throw new HttpError(404, 'not_found', 'No such route.');
    next();
  };
  const magicPerIp = rateLimit({ windowMs: WINDOW_MS, max: 20 });
  const magicPerEmail = rateLimit({
    windowMs: WINDOW_MS,
    max: 5,
    key: (req) => `email:${normalizeEmail((req.body as Partial<MagicRequest> | undefined)?.email) ?? 'invalid'}`,
  });
  const googlePerIp = rateLimit({ windowMs: WINDOW_MS, max: 60 });
  const setupPerIp = rateLimit({ windowMs: WINDOW_MS, max: 10 });
  const signinPerIp = rateLimit({ windowMs: WINDOW_MS, max: 30 });
  const signupPerIp = rateLimit({ windowMs: WINDOW_MS, max: 20 });
  const pairPerIp = rateLimit({ windowMs: PAIR_WINDOW_MS, max: 10 });
  const invitePerIp = rateLimit({ windowMs: WINDOW_MS, max: 30 });

  r.get(ROUTES.auth.me, (req, res) => {
    noStore(res);
    const who = requestUser(ctx, req, res);
    if (!who || who.auto) clearStaleCookie(ctx, req, res);
    const row = who?.row ?? null;
    const body: MeResponse = { user: row ? rowToUser(row) : null, providers: providers(), auth: authState(req, row, !!who?.auto) };
    res.json(body);
  });

  // ---------- owner setup (fresh install) ----------

  r.post(AUTH_ROUTES.setup, setupPerIp, h(async (req, res) => {
    noStore(res);
    const body = (req.body ?? {}) as Partial<SetupRequest>;
    if (!needsSetup(ctx)) throw new HttpError(409, 'already_set_up', 'This site is already set up. Sign in instead.');
    if (!setupTokenOk(ctx, body.setupToken)) throw new HttpError(403, 'setup_token', 'That setup code is not right.');
    const email = normalizeEmail(body.email);
    if (!email) throw badRequest('Enter a valid email address.');
    // The password may be skipped where this computer would then sign in automatically; the
    // owner can add one later in Settings.
    const skip = (body.password === undefined || body.password === null || body.password === '') && setupPasswordOptional(ctx, req);
    const password = skip ? null : validatePassword(body.password, email);
    const displayName = readDisplayName(body.displayName);
    const passwordHash = password === null ? null : await hashPassword(password);
    const row = setupOwner(ctx, { email, passwordHash, displayName });
    if (!passwordHash) setInstanceSetting(ctx.db, SIGN_IN_MODE_KEY, 'home', ctx.now());
    startSession(ctx, req, res, row.id, 'setup');
    const out: AuthUserResponse = { user: rowToUser(row) };
    res.status(201).json(out);
  }));

  // ---------- passwords ----------

  r.post(AUTH_ROUTES.passwordSignIn, signinPerIp, h(async (req, res) => {
    noStore(res);
    const body = (req.body ?? {}) as Partial<PasswordSignInRequest>;
    const email = normalizeEmail(body.email);
    const password = readPasswordInput(body.password);
    if (!email || !password) throw new HttpError(401, 'bad_credentials', 'That email and password don’t match.');
    const ip = req.ip ?? 'unknown';
    const pairKey = `pw:${email}|${ip}`;
    const emailKey = `pw:${email}`;
    for (const [t, k] of [[pwPair, pairKey], [pwEmail, emailKey]] as const) {
      const s = t.check(k);
      if (s.locked) throw lockedError(s.retryAfterMs);
    }
    const row = findUserByEmail(ctx.db, email);
    // Always run one scrypt verify, so unknown emails and password-less accounts take as long.
    const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !row.password_hash || !ok) {
      const a = pwPair.fail(pairKey);
      const b = pwEmail.fail(emailKey);
      if (a.locked || b.locked) throw lockedError(Math.max(a.retryAfterMs, b.retryAfterMs));
      throw new HttpError(401, 'bad_credentials', 'That email and password don’t match.');
    }
    pwPair.succeed(pairKey);
    pwEmail.succeed(emailKey);
    startSession(ctx, req, res, row.id, 'password');
    const out: AuthUserResponse = { user: rowToUser(row) };
    res.json(out);
  }));

  r.post(AUTH_ROUTES.passwordSignUp, signupPerIp, h(async (req, res) => {
    noStore(res);
    const body = (req.body ?? {}) as Partial<PasswordSignUpRequest>;
    const email = normalizeEmail(body.email);
    if (!email) throw badRequest('Enter a valid email address.');
    const displayName = readDisplayName(body.displayName);
    const invite = { token: body.invite };
    // Check the policy before the (slow) hash so a closed site answers at once; createAccount
    // checks again inside its transaction. The policy goes first so that, on an invite-only
    // site, someone without an invite can't learn which emails have accounts.
    assertMayCreateAccount(ctx, email, invite);
    if (findUserByEmail(ctx.db, email)) throw new HttpError(409, 'account_exists', 'An account with this email already exists. Sign in instead.');
    const password = validatePassword(body.password, email);
    const passwordHash = await hashPassword(password);
    const { user, invited } = createAccount(ctx, { email, name: displayName, passwordHash, invite });
    startSession(ctx, req, res, user.id, invited ? 'invite' : 'password');
    const out: AuthUserResponse = { user: rowToUser(user) };
    res.status(201).json(out);
  }));

  // ---------- pairing codes ----------

  r.post(AUTH_ROUTES.pairRedeem, pairPerIp, h((req, res) => {
    noStore(res);
    const g = pairGlobal.check('global');
    if (g.locked) throw lockedError(g.retryAfterMs);
    const body = (req.body ?? {}) as Partial<PairRedeemRequest>;
    const userId = redeemPairingCode(ctx, body.code);
    const row = userId ? getUser(ctx.db, userId) : null;
    if (!row) {
      pairGlobal.fail('global');
      throw new HttpError(400, 'bad_code', 'That code didn’t work. Codes work once and expire after 10 minutes.');
    }
    startSession(ctx, req, res, row.id, 'pairing');
    const out: AuthUserResponse = { user: rowToUser(row) };
    res.json(out);
  }));

  // ---------- invites ----------

  r.get(INVITE_PATH, invitePerIp, (req, res) => {
    noStore(res);
    res.json(inviteInfo(ctx, req.query.token));
  });

  r.post(ROUTES.auth.devLogin, h((req, res) => {
    if (!ctx.config.devLogin) throw new HttpError(404, 'not_found', 'No such route.');
    const { email, name } = (req.body ?? {}) as DevLoginRequest;
    if (typeof email !== 'string' || email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(email)) throw badRequest('A valid email is required.');
    if (name !== undefined && name !== null && (typeof name !== 'string' || name.length > 120)) throw badRequest('Name is too long.');
    const row = findOrCreateUserByEmail(ctx.db, email, ctx.now(), { name: name?.trim() || null });
    startSession(ctx, req, res, row.id, 'dev');
    res.json({ user: rowToUser(row) });
  }));

  // ---------- magic link ----------

  r.post(ROUTES.auth.magicRequest, magicEnabled, magicPerIp, magicPerEmail, h(async (req, res) => {
    const body = (req.body ?? {}) as Partial<MagicRequest>;
    const email = normalizeEmail(body.email);
    if (!email) throw badRequest('Enter a valid email address.');
    sweepExpired(ctx);
    const inviteToken = readInviteToken((body as { invite?: unknown }).invite);
    const inviteHash = inviteToken ? hashInviteToken(inviteToken) : null;
    if (!findUserByEmail(ctx.db, email) && !mayCreateAccount(ctx, email, { token: (body as { invite?: unknown }).invite })) {
      // A new address that may not get an account: answer exactly like a sent link, send nothing.
      noStore(res);
      res.json({ ok: true } satisfies MagicResponse);
      return;
    }
    const url = magicLinkUrl(ctx, createMagicLink(ctx, email, body.redirectTo, inviteHash));
    const mailer = getMailer();
    if (mailer) {
      try {
        await mailer.send(magicLinkEmail(email, url));
      } catch (e) {
        console.error(`[magic-link] sending failed: ${(e as Error).message}`);
        throw new HttpError(502, 'mail_failed', "We couldn't send the email just now. Try again in a moment.");
      }
    } else if (ctx.config.env !== 'test') {
      // No mailer configured: the documented fallback is the server log (the only place a link is logged).
      console.log(`[magic-link] ${email} ${url}`);
    }
    noStore(res);
    const out: MagicResponse = exposeLink() ? { ok: true, devLink: url } : { ok: true };
    res.json(out);
  }));

  r.get(ROUTES.auth.magicVerify, (req, res) => {
    noStore(res);
    if (!ctx.config.magicLink) { res.redirect(302, signinError('link')); return; }
    const got = consumeMagicLink(ctx, req.query.token);
    if (!got) { res.redirect(302, signinError('link')); return; }
    let row: UserRow;
    try {
      row = findOrCreateGated(ctx, got.email, { hash: got.inviteHash });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      res.redirect(302, signinError('closed'));
      return;
    }
    startSession(ctx, req, res, row.id, 'magic');
    res.redirect(302, got.redirectTo);
  });

  // ---------- Google ----------

  r.get(ROUTES.auth.googleStart, googlePerIp, (req, res) => {
    const g = resolveGoogle(ctx);
    if (!g) { res.status(404).json({ error: 'not_found', message: 'Google sign-in is not set up here.' }); return; }
    sweepExpired(ctx);
    noStore(res);
    const invite = readInviteToken(req.query.invite);
    res.redirect(302, beginGoogleSignIn(ctx, g, req.query.redirectTo, invite ? hashInviteToken(invite) : null));
  });

  r.get(ROUTES.auth.googleCallback, h(async (req, res) => {
    const g = resolveGoogle(ctx);
    if (!g) { res.status(404).json({ error: 'not_found', message: 'Google sign-in is not set up here.' }); return; }
    noStore(res);
    try {
      if (typeof req.query.error === 'string') {
        // The person cancelled or Google refused; burn the state so it can't be replayed.
        consumeState(ctx, req.query.state);
        throw new GoogleAuthError(`google_${req.query.error.slice(0, 40)}`);
      }
      const { user, redirectTo } = await completeGoogleSignIn(ctx, g, { code: req.query.code, state: req.query.state }, opts.googleKeys);
      startSession(ctx, req, res, user.id, 'google');
      res.redirect(302, redirectTo);
    } catch (e) {
      if (!(e instanceof GoogleAuthError)) console.error(e);
      else if (ctx.config.env !== 'test') console.warn(`[google] sign-in failed: ${e.reason}`);
      res.redirect(302, signinError(e instanceof GoogleAuthError && e.reason === 'closed' ? 'closed' : 'google'));
    }
  }));

  r.post(ROUTES.auth.signout, (req, res) => {
    endSession(ctx, req, res);
    res.json({ ok: true });
  });

  return r;
}
