// OWNER: S01 server-core. Frozen export used by S02 (magic links) and others.
// In-memory fixed-window limiter (single process). Responds 429 { error: 'rate_limited' }.
import type { Request, RequestHandler } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Bucket key; default = client IP. */
  key?: (req: Request) => string;
}

export function rateLimit(o: RateLimitOptions): RequestHandler {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req, res, next) => {
    const k = o.key ? o.key(req) : (req.ip ?? 'unknown');
    const now = Date.now();
    const b = hits.get(k);
    if (!b || b.reset <= now) {
      hits.set(k, { n: 1, reset: now + o.windowMs });
      next();
      return;
    }
    b.n += 1;
    if (b.n > o.max) {
      res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Try again in a few minutes.' });
      return;
    }
    next();
  };
}
