// The one place that decides whether a link may be opened. Notes, margin notes, chat answers,
// web sources, shared pages, exports and connector tiles all go through `safeUrl`, so a
// javascript:, data:, file: or relative target never becomes something a click can follow.

/** The only schemes a link may use. */
export const SAFE_URL_PROTOCOLS: readonly string[] = ['http:', 'https:', 'mailto:'];

const MAX_URL_LENGTH = 4096;

/**
 * Returns the link target (trimmed) when it is an absolute http(s) URL with a host and no
 * user:password, or a mailto: address; otherwise null. Browsers parse the result exactly as
 * `URL` does here, so what is checked is what opens.
 */
export function safeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_URL_LENGTH) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!SAFE_URL_PROTOCOLS.includes(u.protocol)) return null;
  if (u.protocol === 'mailto:') return /^mailto:/i.test(s) && u.pathname.length > 0 ? s : null;
  // "http:example.com" parses, but only the spelled-out form is a link a reader can trust.
  if (!/^https?:\/\//i.test(s)) return null;
  if (!u.hostname || u.username || u.password) return null;
  return s;
}

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const EMAIL_RE = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/**
 * What a writer types or pastes as a link address: a full URL, a bare domain ("example.com/x",
 * which gets https://) or an email address (which gets mailto:). Returns a safe URL or null.
 */
export function normalizeUserUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || /\s/.test(s)) return null;
  const scheme = SCHEME_RE.exec(s);
  // "example.com:8080/x" has a dot before the colon: that's a host and port, not a scheme.
  if (scheme && !scheme[1].includes('.')) return safeUrl(s);
  if (EMAIL_RE.test(s)) return safeUrl(`mailto:${s}`);
  if (s.startsWith('/') || s.startsWith('#') || s.startsWith('.')) return null;
  if (!/^[^/?#]+\.[^/?#]+/.test(s) && !/^localhost\b/i.test(s)) return null; // needs a dotted host
  return safeUrl(`https://${s}`);
}

/** The host to show for a link (no "www."), or the input when it isn't a URL. */
export function urlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
