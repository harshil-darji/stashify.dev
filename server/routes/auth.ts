// OWNER: S02 auth. Planner wrote a working me/dev-login/signout so other slices' tests
// can sign in from day one. S02 adds magic links, Google OAuth (state + PKCE), rate limits,
// redirect allow-listing and tests. Keep dev-login's request/response shape.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { h, badRequest, HttpError } from '../lib/http';
import { ROUTES, type DevLoginRequest, type MeResponse } from '../../shared/api';
import { userFromRequest, startSession, endSession } from '../auth/session';
import { findOrCreateUserByEmail, rowToUser } from '../auth/users';

export function authRouter(ctx: Ctx): Router {
  const r = Router();
  const providers = () => ({ google: !!ctx.config.google, magicLink: ctx.config.magicLink, dev: ctx.config.devLogin });

  r.get(ROUTES.auth.me, (req, res) => {
    const row = userFromRequest(ctx, req);
    const body: MeResponse = { user: row ? rowToUser(row) : null, providers: providers() };
    res.json(body);
  });

  r.post(ROUTES.auth.devLogin, h((req, res) => {
    if (!ctx.config.devLogin) throw new HttpError(404, 'not_found', 'No such route.');
    const { email, name } = (req.body ?? {}) as DevLoginRequest;
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(email)) throw badRequest('A valid email is required.');
    const row = findOrCreateUserByEmail(ctx.db, email, ctx.now(), { name: name ?? null });
    startSession(ctx, req, res, row.id);
    res.json({ user: rowToUser(row) });
  }));

  r.post(ROUTES.auth.signout, (req, res) => {
    endSession(ctx, req, res);
    res.json({ ok: true });
  });

  // TODO(S02): magicRequest, magicVerify, googleStart, googleCallback.
  return r;
}
