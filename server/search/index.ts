// OWNER: S17 web-images. Frozen exports used by S05 and S11.
// Pluggable web search: none (default) | searxng | brave | wikipedia | mock (deterministic, for
// tests). Configured by env: SEARCH_PROVIDER, SEARXNG_URL, BRAVE_API_KEY, WIKIPEDIA_API_URL
// (+ optional BRAVE_SEARCH_URL, SEARCH_TIMEOUT_MS). Results become Source[] ({n,url,title,snippet}); callers persist them
// with the message (sources_json) using sourcesToJson / sourcesFromJson below.
import type { Ctx } from '../lib/http';
import type { Source } from '../../shared/types';
import { clampLimit, cleanQuery, toSources, plainText, safeUrl, MAX_SNIPPET_CHARS, MAX_TITLE_CHARS, type RawResult } from './normalize';
import { searchBrave, searchMock, searchSearxng, type AdapterOptions } from './providers';
import { searchWikipedia } from './wikipedia';

export const DEFAULT_SEARCH_TIMEOUT_MS = 8000;

export function webSearchAvailable(ctx: Ctx): boolean {
  const s = ctx.config.search;
  switch (s.provider) {
    case 'mock': return true;
    case 'searxng': return Boolean(s.searxngUrl);
    case 'brave': return Boolean(s.braveKey);
    case 'wikipedia': return true;
    default: return false;
  }
}

export interface WebSearchOptions {
  limit?: number;
  signal?: AbortSignal;
  /** Per-call timeout; defaults to SEARCH_TIMEOUT_MS or 8s. */
  timeoutMs?: number;
  /** Tests: the fetch the HTTP providers use. */
  fetchImpl?: AdapterOptions['fetchImpl'];
}

/** Up to `limit` results, numbered from 1. Returns [] on failure (never throws). */
export async function webSearch(ctx: Ctx, query: string, opts: WebSearchOptions = {}): Promise<Source[]> {
  try {
    if (!webSearchAvailable(ctx)) return [];
    const q = cleanQuery(query);
    if (!q) return [];
    const limit = clampLimit(opts.limit);
    const cfg = ctx.config.search as typeof ctx.config.search & { braveUrl?: string; timeoutMs?: number };
    const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs ?? (Number(process.env.SEARCH_TIMEOUT_MS) || DEFAULT_SEARCH_TIMEOUT_MS);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let raw: RawResult[];
    switch (cfg.provider) {
      case 'mock':
        raw = searchMock(q);
        break;
      case 'searxng':
        raw = await searchSearxng(cfg.searxngUrl, q, { limit, signal, fetchImpl: opts.fetchImpl });
        break;
      case 'brave':
        raw = await searchBrave(cfg.braveKey, q, { limit, signal, fetchImpl: opts.fetchImpl, baseUrl: cfg.braveUrl ?? process.env.BRAVE_SEARCH_URL });
        break;
      case 'wikipedia':
        raw = await searchWikipedia(q, { limit, signal, fetchImpl: opts.fetchImpl, apiUrl: cfg.wikipediaUrl });
        break;
      default:
        return [];
    }
    return toSources(raw, limit);
  } catch (err) {
    // Never log the query (it is the writer's text) or any key; the reason is enough.
    if (ctx.config.env !== 'test') console.warn(`[web-search] ${ctx.config.search.provider} failed: ${(err as Error)?.name ?? 'Error'}`);
    return [];
  }
}

/** Format results for the WEB_RESULTS prompt section: "[n] title — url\nsnippet". */
export function formatSources(sources: Source[]): string {
  return sources.map((s) => `[${s.n}] ${s.title} — ${s.url}${s.snippet ? `\n${s.snippet}` : ''}`).join('\n\n');
}

/** Serialise sources for a `sources_json` column. */
export function sourcesToJson(sources: Source[] | null | undefined): string {
  return JSON.stringify(sanitizeSources(sources ?? []));
}

/** Parse a `sources_json` column defensively (bad JSON or bad entries are dropped). */
export function sourcesFromJson(json: string | null | undefined): Source[] {
  if (!json) return [];
  try {
    return sanitizeSources(JSON.parse(json) as unknown);
  } catch {
    return [];
  }
}

/** Keep only well-formed sources with safe http(s) URLs; preserves each `n`. */
export function sanitizeSources(v: unknown): Source[] {
  if (!Array.isArray(v)) return [];
  const out: Source[] = [];
  for (const s of v as Array<Record<string, unknown>>) {
    if (!s || typeof s !== 'object') continue;
    const url = safeUrl(s.url);
    const n = Number(s.n);
    if (!url || !Number.isInteger(n) || n < 1) continue;
    const title = plainText(s.title, MAX_TITLE_CHARS) || new URL(url).hostname;
    const snippet = plainText(s.snippet, MAX_SNIPPET_CHARS);
    out.push({ n, url, title, ...(snippet ? { snippet } : {}) });
  }
  return out;
}
