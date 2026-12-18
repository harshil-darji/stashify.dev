// OWNER: S02 auth. Frozen export: requireUser(ctx). Sets res.locals.user (User) and
// res.locals.userRow (UserRow); read them via currentUser(res) from lib/http.
// res.locals.autoSignIn is true when the request carried no session and was signed in as the
// owner automatically (server/auth/autoSignIn.ts); nothing is stored for it.
import type { RequestHandler } from 'express';
import type { Ctx } from '../lib/http';
import { clearStaleCookie } from './session';
import { requestUser } from './autoSignIn';
import { rowToUser } from './users';

export function requireUser(ctx: Ctx): RequestHandler {
  return (req, res, next) => {
    const who = requestUser(ctx, req, res);
    if (!who) {
      clearStaleCookie(ctx, req, res);
      res.status(401).json({ error: 'unauthorized', message: 'Sign in to continue.' });
      return;
    }
    if (who.auto) clearStaleCookie(ctx, req, res);
    res.locals.user = rowToUser(who.row);
    res.locals.userRow = who.row;
    res.locals.autoSignIn = who.auto;
    next();
  };
}
