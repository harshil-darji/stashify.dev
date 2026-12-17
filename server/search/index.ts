// OWNER: S17 web-images. Frozen exports used by S05 and S11.
// Pluggable web search: none (default) | searxng | brave | mock (deterministic, for tests).
import type { Ctx } from '../lib/http';
import type { Source } from '../../shared/types';

export function webSearchAvailable(ctx: Ctx): boolean {
  return ctx.config.search.provider !== 'none';
}

/** Up to `limit` results, numbered from 1. Returns [] on failure (never throws). */
export async function webSearch(_ctx: Ctx, _query: string, _opts: { limit?: number; signal?: AbortSignal } = {}): Promise<Source[]> {
  return []; // TODO(S17)
}

/** Format results for the WEB_RESULTS prompt section: "[n] title — url\nsnippet". */
export function formatSources(sources: Source[]): string {
  return sources.map((s) => `[${s.n}] ${s.title} — ${s.url}${s.snippet ? `\n${s.snippet}` : ''}`).join('\n\n');
}
