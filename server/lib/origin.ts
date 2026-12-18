// OWNER: Slice 0 (coordinator). Origin check for state-changing /api requests, on top of the
// JSON-only CSRF guard. Mounted in server/app.ts right after csrfGuard.
//   - POST/PUT/PATCH/DELETE with an Origin header outside the allowed set → 403 bad_origin.
//   - Sec-Fetch-Site: cross-site on those methods → 403 bad_origin.
//   - Requests without Origin (curl, server-to-server, node tests) pass. No Host check (proxies).
// Allowed: the PUBLIC_URL origin, ALLOWED_ORIGINS, and any loopback origin outside production.
import type { RequestHandler } from 'express';
import type { Config } from '../config';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/** True when `origin` (an Origin header value) may make state-changing requests. */
export function isAllowedOrigin(config: Pick<Config, 'env' | 'publicUrl' | 'allowedOrigins'>, origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // includes the literal "null" origin
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const o = parsed.origin;
  if (o === new URL(config.publicUrl).origin) return true;
  if (config.allowedOrigins?.includes(o)) return true;
  return config.env !== 'production' && isLoopbackHost(parsed.hostname);
}

export function originGuard(config: Pick<Config, 'env' | 'publicUrl' | 'allowedOrigins'>): RequestHandler {
  return (req, res, next) => {
    if (!STATE_CHANGING.has(req.method)) { next(); return; }
    const site = req.headers['sec-fetch-site'];
    const origin = req.headers.origin;
    const crossSite = typeof site === 'string' && site.toLowerCase() === 'cross-site';
    if (crossSite || (typeof origin === 'string' && !isAllowedOrigin(config, origin))) {
      res.status(403).json({ error: 'bad_origin', message: 'This request came from another site.' });
      return;
    }
    next();
  };
}
