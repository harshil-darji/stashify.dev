// OWNER: S17 web-images. Search adapters. Each takes a cleaned query and returns raw results;
// errors propagate to webSearch(), which turns every failure into [].
import type { RawResult } from './normalize';

export const BRAVE_DEFAULT_URL = 'https://api.search.brave.com/res/v1/web/search';
/** Largest provider response we will parse. */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface AdapterOptions {
  limit: number;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** A provider answered with an HTTP error. `retryAfterMs` comes from its Retry-After header. */
export class SearchHttpError extends Error {
  constructor(public status: number, public retryAfterMs: number | null) {
    super(`search provider returned ${status}`);
    this.name = 'SearchHttpError';
  }
}

/** Retry-After as milliseconds (seconds or an HTTP date), or null. */
function retryAfterMs(v: string | null): number | null {
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

export async function getJson(url: string, headers: Record<string, string>, o: AdapterOptions): Promise<unknown> {
  const f = o.fetchImpl ?? fetch;
  const res = await f(url, { method: 'GET', headers: { Accept: 'application/json', ...headers }, signal: o.signal, redirect: 'error' });
  if (!res.ok) throw new SearchHttpError(res.status, retryAfterMs(res.headers.get('retry-after')));
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_RESPONSE_BYTES) throw new Error('search response too large');
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error('search response too large');
  return JSON.parse(text) as unknown;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** SearXNG JSON API (`format=json` must be enabled on the instance). */
export async function searchSearxng(baseUrl: string, query: string, o: AdapterOptions): Promise<RawResult[]> {
  if (!baseUrl) throw new Error('SEARXNG_URL is not set');
  const u = new URL(baseUrl.replace(/\/+$/, '') + '/search');
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'json');
  u.searchParams.set('safesearch', '1');
  const data = obj(await getJson(u.href, {}, o));
  return asArray(data.results).slice(0, o.limit * 3).map((r) => {
    const x = obj(r);
    return { url: x.url, title: x.title, snippet: x.content };
  });
}

/** Brave Search web API. */
export async function searchBrave(apiKey: string, query: string, o: AdapterOptions & { baseUrl?: string }): Promise<RawResult[]> {
  if (!apiKey) throw new Error('BRAVE_API_KEY is not set');
  const u = new URL(o.baseUrl || BRAVE_DEFAULT_URL);
  u.searchParams.set('q', query);
  u.searchParams.set('count', String(Math.min(20, o.limit * 2)));
  u.searchParams.set('safesearch', 'moderate');
  const data = obj(await getJson(u.href, { 'X-Subscription-Token': apiKey }, o));
  return asArray(obj(data.web).results).slice(0, o.limit * 3).map((r) => {
    const x = obj(r);
    return { url: x.url, title: x.title, snippet: x.description };
  });
}

/** URL-safe slug of the query, for the deterministic mock. */
export function slugify(q: string): string {
  const s = q
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return s || 'query';
}

/** Deterministic: two fixed sources derived from the query. No network. */
export function searchMock(query: string): RawResult[] {
  const slug = slugify(query);
  const short = query.length > 80 ? query.slice(0, 79) + '…' : query;
  return [
    {
      url: `https://example.org/search/${slug}`,
      title: `Overview: ${short}`,
      snippet: `A reference summary about "${short}", with background and key facts.`,
    },
    {
      url: `https://example.org/search/${slug}/sources`,
      title: `Further reading: ${short}`,
      snippet: `Primary sources and a short discussion related to "${short}".`,
    },
  ];
}
