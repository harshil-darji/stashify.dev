// OWNER: S01 server-core. Frozen export used by S02 (magic links) and others.
// In-memory fixed-window limiter (single process). Responds 429 { error: 'rate_limited' }.
//
//   router.post(path, rateLimit({ windowMs: 15 * 60_000, max: 20 }), handler)              // per IP
//   router.post(path, rateLimit({ windowMs: 15 * 60_000, max: 5, key: (r) => r.body.email }), handler)
//
// Buckets live in memory, so limits reset on restart and are per process (this app runs as one).
import type { Request, RequestHandler } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Bucket key; default = client IP. Return '' or null to skip limiting this request. */
  key?: (req: Request) => string | null | undefined;
  /** Message in the 429 body. */
  message?: string;
  /** Clock (tests). Default Date.now. */
  now?: () => number;
}

export interface RateLimiter extends RequestHandler {
  /** Forget every bucket (tests, or after a config change). */
  reset(): void;
  /** Hits left for a key in its current window. */
  remaining(key: string): number;
}

export function rateLimit(o: RateLimitOptions): RateLimiter {
  if (!(o.windowMs > 0) || !(o.max >= 0)) throw new Error('rateLimit: windowMs must be > 0 and max >= 0');
  const now = o.now ?? Date.now;
  const hits = new Map<string, { n: number; reset: number }>();
  let lastSweep = now();

  // Drop expired buckets at most once per window so memory stays bounded by active keys.
  const sweep = (t: number) => {
    if (t - lastSweep < o.windowMs) return;
    lastSweep = t;
    for (const [k, b] of hits) if (b.reset <= t) hits.delete(k);
  };

  const handler = ((req, res, next) => {
    const raw = o.key ? o.key(req) : (req.ip ?? req.socket?.remoteAddress ?? 'unknown');
    if (raw === null || raw === undefined || raw === '') { next(); return; }
    const k = String(raw).toLowerCase();
    const t = now();
    sweep(t);
    let b = hits.get(k);
    if (!b || b.reset <= t) {
      b = { n: 0, reset: t + o.windowMs };
      hits.set(k, b);
    }
    b.n += 1;
    const left = Math.max(0, o.max - b.n);
    const resetSec = Math.max(1, Math.ceil((b.reset - t) / 1000));
    res.setHeader('RateLimit-Limit', String(o.max));
    res.setHeader('RateLimit-Remaining', String(left));
    res.setHeader('RateLimit-Reset', String(resetSec));
    if (b.n > o.max) {
      res.setHeader('Retry-After', String(resetSec));
      res.status(429).json({ error: 'rate_limited', message: o.message ?? 'Too many attempts. Try again in a few minutes.' });
      return;
    }
    next();
  }) as RateLimiter;

  handler.reset = () => { hits.clear(); };
  handler.remaining = (key: string) => {
    const b = hits.get(key.toLowerCase());
    if (!b || b.reset <= now()) return o.max;
    return Math.max(0, o.max - b.n);
  };
  return handler;
}
