// Keyless web search fallback: the Wikipedia (MediaWiki) search API. It needs no key or account,
// so search works on a fresh server, but it only finds Wikipedia articles. We send a descriptive
// User-Agent as Wikimedia's API etiquette asks, keep to one request per question, and back off
// for a while after a 429, 403 or 5xx instead of retrying.
import { readFileSync } from 'node:fs';
import type { RawResult } from './normalize';
import { getJson, SearchHttpError, type AdapterOptions } from './providers';

export const WIKIPEDIA_DEFAULT_API_URL = 'https://en.wikipedia.org/w/api.php';
/** How long to leave the API alone after it refused or failed. */
export const WIKIPEDIA_COOLDOWN_MS = 60_000;
/** The longest a Retry-After header may stretch that pause. */
export const WIKIPEDIA_MAX_COOLDOWN_MS = 10 * 60_000;
const PROJECT_URL = 'https://github.com/harshil-darji/stashify.dev';

let version: string | null = null;

/** Stashify/<version> (<project url>), as Wikimedia's User-Agent policy asks. */
export function wikipediaUserAgent(): string {
  if (version === null) {
    try {
      const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
      version = typeof pkg.version === 'string' && /^[\w.+-]{1,40}$/.test(pkg.version) ? pkg.version : '0';
    } catch {
      version = '0';
    }
  }
  return `Stashify/${version} (${PROJECT_URL})`;
}

/** Per API endpoint: no requests before this time (ms since epoch). */
const cooldownUntil = new Map<string, number>();

/** Tests: forget every pause. */
export function resetWikipediaCooldown(): void {
  cooldownUntil.clear();
}

/** True while the endpoint is paused after an error. */
export function wikipediaCoolingDown(apiUrl: string, now = Date.now()): boolean {
  const until = cooldownUntil.get(apiUrl);
  if (until === undefined) return false;
  if (until <= now) {
    cooldownUntil.delete(apiUrl);
    return false;
  }
  return true;
}

/**
 * The article address for a title on the wiki behind `apiUrl`: same origin, `/wiki/` and the
 * title with spaces as underscores, percent-encoded so no title can change the path or add a
 * query. Null for a title that isn't plain text.
 */
export function wikipediaArticleUrl(apiUrl: string, title: unknown): string | null {
  if (typeof title !== 'string') return null;
  const t = title.trim();
  // eslint-disable-next-line no-control-regex
  if (!t || t.length > 255 || /[\u0000-\u001f\u007f]/.test(t)) return null;
  let origin: string;
  try {
    const u = new URL(apiUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    origin = u.origin;
  } catch {
    return null;
  }
  return `${origin}/wiki/${encodeURIComponent(t.replace(/ /g, '_'))}`;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * Search article titles and text. Returns [] while paused; an HTTP error throws (webSearch turns
 * it into []), and a 429, 403 or 5xx also starts the pause.
 */
export async function searchWikipedia(query: string, o: AdapterOptions & { apiUrl?: string }): Promise<RawResult[]> {
  const apiUrl = o.apiUrl || WIKIPEDIA_DEFAULT_API_URL;
  if (wikipediaCoolingDown(apiUrl)) return [];
  const u = new URL(apiUrl);
  u.searchParams.set('action', 'query');
  u.searchParams.set('list', 'search');
  u.searchParams.set('srsearch', query);
  u.searchParams.set('srlimit', String(Math.min(20, Math.max(1, o.limit))));
  u.searchParams.set('srprop', 'snippet');
  u.searchParams.set('format', 'json');
  u.searchParams.set('formatversion', '2');
  u.searchParams.set('utf8', '1');
  let data: Record<string, unknown>;
  try {
    data = obj(await getJson(u.href, { 'User-Agent': wikipediaUserAgent(), 'Api-User-Agent': wikipediaUserAgent() }, o));
  } catch (err) {
    if (err instanceof SearchHttpError && (err.status === 429 || err.status === 403 || err.status >= 500)) {
      const wait = Math.min(WIKIPEDIA_MAX_COOLDOWN_MS, Math.max(WIKIPEDIA_COOLDOWN_MS, err.retryAfterMs ?? 0));
      cooldownUntil.set(apiUrl, Date.now() + wait);
    }
    throw err;
  }
  const hits = obj(data.query).search;
  if (!Array.isArray(hits)) return [];
  return hits.slice(0, o.limit * 2).map((h) => {
    const x = obj(h);
    return { url: wikipediaArticleUrl(apiUrl, x.title), title: x.title, snippet: x.snippet };
  });
}
