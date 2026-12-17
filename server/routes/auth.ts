// OWNER: S02 auth. Public auth routes: me, dev-login, magic link, Google OAuth, sign-out.
import { Router, type Request, type Response } from 'express';
import type { Ctx } from '../lib/http';
import { h, badRequest, HttpError } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { ROUTES, PAGES, type DevLoginRequest, type MagicRequest, type MagicResponse, type MeResponse } from '../../shared/api';
import { userFromRequestSliding, clearStaleCookie, startSession, endSession, sweepExpired } from '../auth/session';
import { findOrCreateUserByEmail, rowToUser } from '../auth/users';
import { normalizeEmail, createMagicLink, magicLinkUrl, consumeMagicLink } from '../auth/magic';
import { getMailer, magicLinkEmail } from '../auth/mailer';
import { beginGoogleSignIn, completeGoogleSignIn, consumeState, GoogleAuthError, type KeyResolver } from '../auth/google';

const WINDOW_MS = 15 * 60_000;

export interface AuthRouterOptions {
  /** Tests: resolve id_token signing keys without the JWKS fetch. */
  googleKeys?: KeyResolver;
}

function signinError(code: 'link' | 'google'): string {
  return `${PAGES.signin}?error=${code}`;
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
}

export function authRouter(ctx: Ctx, opts: AuthRouterOptions = {}): Router {
  const r = Router();
  const providers = () => ({ google: !!ctx.config.google, magicLink: ctx.config.magicLink, dev: ctx.config.devLogin });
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

  r.get(ROUTES.auth.me, (req, res) => {
    noStore(res);
    const row = userFromRequestSliding(ctx, req, res);
    if (!row) clearStaleCookie(ctx, req, res);
    const body: MeResponse = { user: row ? rowToUser(row) : null, providers: providers() };
    res.json(body);
  });

  r.post(ROUTES.auth.devLogin, h((req, res) => {
    if (!ctx.config.devLogin) throw new HttpError(404, 'not_found', 'No such route.');
    const { email, name } = (req.body ?? {}) as DevLoginRequest;
    if (typeof email !== 'string' || email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(email)) throw badRequest('A valid email is required.');
    if (name !== undefined && name !== null && (typeof name !== 'string' || name.length > 120)) throw badRequest('Name is too long.');
    const row = findOrCreateUserByEmail(ctx.db, email, ctx.now(), { name: name?.trim() || null });
    startSession(ctx, req, res, row.id);
    res.json({ user: rowToUser(row) });
  }));

  // ---------- magic link ----------

  r.post(ROUTES.auth.magicRequest, magicEnabled, magicPerIp, magicPerEmail, h(async (req, res) => {
    const body = (req.body ?? {}) as Partial<MagicRequest>;
    const email = normalizeEmail(body.email);
    if (!email) throw badRequest('Enter a valid email address.');
    sweepExpired(ctx);
    const url = magicLinkUrl(ctx, createMagicLink(ctx, email, body.redirectTo));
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
    const row = findOrCreateUserByEmail(ctx.db, got.email, ctx.now());
    startSession(ctx, req, res, row.id);
    res.redirect(302, got.redirectTo);
  });

  // ---------- Google ----------

  r.get(ROUTES.auth.googleStart, googlePerIp, (req, res) => {
    const g = ctx.config.google;
    if (!g) { res.status(404).json({ error: 'not_found', message: 'Google sign-in is not set up here.' }); return; }
    sweepExpired(ctx);
    noStore(res);
    res.redirect(302, beginGoogleSignIn(ctx, g, req.query.redirectTo));
  });

  r.get(ROUTES.auth.googleCallback, h(async (req, res) => {
    const g = ctx.config.google;
    if (!g) { res.status(404).json({ error: 'not_found', message: 'Google sign-in is not set up here.' }); return; }
    noStore(res);
    try {
      if (typeof req.query.error === 'string') {
        // The person cancelled or Google refused; burn the state so it can't be replayed.
        consumeState(ctx, req.query.state);
        throw new GoogleAuthError(`google_${req.query.error.slice(0, 40)}`);
      }
      const { user, redirectTo } = await completeGoogleSignIn(ctx, g, { code: req.query.code, state: req.query.state }, opts.googleKeys);
      startSession(ctx, req, res, user.id);
      res.redirect(302, redirectTo);
    } catch (e) {
      if (!(e instanceof GoogleAuthError)) console.error(e);
      else if (ctx.config.env !== 'test') console.warn(`[google] sign-in failed: ${e.reason}`);
      res.redirect(302, signinError('google'));
    }
  }));

  r.post(ROUTES.auth.signout, (req, res) => {
    endSession(ctx, req, res);
    res.json({ ok: true });
  });

  return r;
}
