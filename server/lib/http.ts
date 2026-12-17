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
export const tooLarge = (msg = 'That is too large.') => new HttpError(413, 'too_large', msg);
export const unsupportedMediaType = (msg = 'Send this request as JSON.') => new HttpError(415, 'unsupported_media_type', msg);
export const tooManyRequests = (msg = 'Too many requests. Try again in a few minutes.') => new HttpError(429, 'rate_limited', msg);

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

/**
 * Validate `value` with any schema exposing zod's `safeParse` and return the parsed data,
 * or throw a 400 naming the first problem ("title: Too long").
 */
export function parseWith<T>(
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } },
  value: unknown,
): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const first = r.error.issues[0];
  const where = first?.path?.length ? `${first.path.map(String).join('.')}: ` : '';
  throw badRequest(`${where}${first?.message ?? 'Invalid request.'}`);
}

/** The bare media type of a request ("application/json"), lower-cased, or '' when absent. */
export function mediaType(req: Request): string {
  const ct = req.headers['content-type'];
  return typeof ct === 'string' ? ct.split(';')[0].trim().toLowerCase() : '';
}

function hasBody(req: Request): boolean {
  const len = req.headers['content-length'];
  if (len !== undefined) return Number(len) > 0;
  return req.headers['transfer-encoding'] !== undefined;
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF guard for /api. The session cookie is SameSite=Lax, and on top of that every
 * state-changing request must be JSON: a cross-site page can only send JSON with a CORS
 * preflight, which this server never answers. Exceptions:
 *  - POST /api/assets carries raw image bytes and must be image/*.
 *  - DELETE with no body needs no content type.
 * Anything else gets 415.
 */
export function csrfGuard(): RequestHandler {
  return (req, res, next) => {
    if (!STATE_CHANGING.has(req.method)) { next(); return; }
    const type = mediaType(req);
    if (type === 'application/json') { next(); return; }
    if (req.method === 'POST' && req.path === '/assets' && type.startsWith('image/')) { next(); return; }
    if (req.method === 'DELETE' && !type && !hasBody(req)) { next(); return; }
    // Drain nothing: we answer immediately and let the connection close if a body is pending.
    res.setHeader('Connection', 'close');
    res.status(415).json({ error: 'unsupported_media_type', message: 'Send this request as JSON.' });
  };
}

/** Content-Security-Policy for the web app's HTML (production). */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // KaTeX and the editor set style attributes
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/** Content-Security-Policy for API responses (JSON, SSE, images, audio): nothing may run. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

/** Security headers on every response. CSP: the app policy on pages, a locked-down one on /api. */
export function securityHeaders(config: Pick<Config, 'env' | 'publicUrl'>): RequestHandler {
  const https = config.publicUrl.startsWith('https://');
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Origin-Agent-Cluster', '?1');
    // Dictation needs the microphone; nothing else is used.
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()');
    if (https) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    const isApi = req.path === '/api' || req.path.startsWith('/api/');
    if (isApi) res.setHeader('Content-Security-Policy', API_CSP);
    else if (config.env === 'production') res.setHeader('Content-Security-Policy', APP_CSP);
    next();
  };
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) { res.end(); return; }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra ?? {}) });
    return;
  }
  const e = err as { type?: string; status?: number; statusCode?: number; expose?: boolean; message?: string };
  if (e?.type === 'entity.too.large') { res.status(413).json({ error: 'too_large', message: 'That is too large.' }); return; }
  if (e?.type === 'entity.parse.failed') { res.status(400).json({ error: 'bad_request', message: 'Invalid JSON.' }); return; }
  if (e?.type === 'charset.unsupported' || e?.type === 'encoding.unsupported') {
    res.status(415).json({ error: 'unsupported_media_type', message: 'Unsupported request encoding.' });
    return;
  }
  if (e?.type === 'request.aborted') { res.end(); return; }
  const status = e?.status ?? e?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && e?.expose) {
    res.status(status).json({ error: 'bad_request', message: e.message ?? 'Bad request.' });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'server_error', message: 'Something went wrong on our side.' });
}
