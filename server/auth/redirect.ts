// OWNER: S02 auth. Open-redirect protection for every post-sign-in redirect.
// Only same-origin relative paths survive; anything else falls back to "/".

const FALLBACK = '/';
const ORIGIN = 'http://same.invalid';

/**
 * Normalise a caller-supplied redirect target to a safe same-origin path.
 * Rejects absolute URLs, protocol-relative (`//evil.com`), backslash tricks (`/\evil.com`),
 * control characters, other schemes (`javascript:`), API routes and over-long values.
 */
export function safeRedirect(input: unknown): string {
  if (typeof input !== 'string') return FALLBACK;
  const s = input.trim();
  if (!s || s.length > 1024) return FALLBACK;
  if (!s.startsWith('/') || s.startsWith('//')) return FALLBACK;
  // Browsers treat "\" like "/", so "/\evil.com" is protocol-relative. Reject any backslash.
  if (s.includes('\\')) return FALLBACK;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return FALLBACK;
  let u: URL;
  try { u = new URL(s, ORIGIN); } catch { return FALLBACK; }
  if (u.origin !== ORIGIN) return FALLBACK;
  if (u.pathname.startsWith('/api/') || u.pathname === '/api') return FALLBACK;
  // Don't bounce back to the sign-in page after signing in.
  if (u.pathname === '/signin') return FALLBACK;
  const out = u.pathname + u.search + u.hash;
  return out.startsWith('//') ? FALLBACK : out;
}
