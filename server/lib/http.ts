// OWNER: S01 server-core. Frozen helpers used by every router.
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { User } from '../../shared/types';
import type { DB } from '../db/index';
import type { Config } from '../config';

/** Shared server context handed to every router factory. */
export interface Ctx {
  db: DB;
  config: Config;
  now: () => number;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
export const notFound = (what = 'Not found') => new HttpError(404, 'not_found', what);
export const badRequest = (msg: string) => new HttpError(400, 'bad_request', msg);
export const unauthorized = () => new HttpError(401, 'unauthorized', 'Sign in to continue.');

/** The signed-in user, set by requireUser (server/auth/middleware.ts). */
export function currentUser(res: Response): User {
  const u = res.locals.user as User | undefined;
  if (!u) throw unauthorized();
  return u;
}

/** Wrap an async handler so thrown errors reach the error middleware. */
export function h(fn: (req: Request, res: Response, next: NextFunction) => unknown): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) { res.end(); return; }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra ?? {}) });
    return;
  }
  const e = err as { type?: string; status?: number; message?: string };
  if (e?.type === 'entity.too.large') { res.status(413).json({ error: 'too_large', message: 'That is too large.' }); return; }
  if (e?.type === 'entity.parse.failed') { res.status(400).json({ error: 'bad_request', message: 'Invalid JSON.' }); return; }
  console.error(err);
  res.status(500).json({ error: 'server_error', message: 'Something went wrong on our side.' });
}
