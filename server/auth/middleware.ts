// OWNER: S02 auth. Frozen export: requireUser(ctx). Sets res.locals.user (User) and
// res.locals.userRow (UserRow); read them via currentUser(res) from lib/http.
import type { RequestHandler } from 'express';
import type { Ctx } from '../lib/http';
import { userFromRequestSliding, clearStaleCookie } from './session';
import { rowToUser } from './users';

export function requireUser(ctx: Ctx): RequestHandler {
  return (req, res, next) => {
    const row = userFromRequestSliding(ctx, req, res);
    if (!row) {
      clearStaleCookie(ctx, req, res);
      res.status(401).json({ error: 'unauthorized', message: 'Sign in to continue.' });
      return;
    }
    res.locals.user = rowToUser(row);
    res.locals.userRow = row;
    next();
  };
}
