// OWNER: S17 web-images. Shared clean-up for search results from any provider.
import type { Source } from '../../shared/types';

export const MAX_TITLE_CHARS = 200;
export const MAX_SNIPPET_CHARS = 400;
export const MAX_QUERY_CHARS = 400;
export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 10;

/** A result as a provider returns it, before clean-up and numbering. */
export interface RawResult {
  url?: unknown;
  title?: unknown;
  snippet?: unknown;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", hellip: '…', mdash: '—', ndash: '–',
};

/** Plain text from a provider string: tags removed, common entities decoded, whitespace collapsed. */
export function plainText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  let s = v.replace(/<[^>]*>/g, '');
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return safeChar(parseInt(k.slice(2), 16)) ?? m;
    if (k.startsWith('#')) return safeChar(parseInt(k.slice(1), 10)) ?? m;
    return ENTITIES[k] ?? m;
  });
  // Drop control characters, keep newlines out of one-line fields.
  s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + '…';
  return s;
}

function safeChar(cp: number): string | null {
  if (!Number.isFinite(cp) || cp < 32 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
  return String.fromCodePoint(cp);
}

/** Only absolute http(s) URLs with no credentials; returns the normalised href or null. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Clean, dedupe by URL, cap at `limit`, and number from 1. */
export function toSources(raw: RawResult[], limit: number): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (out.length >= limit) break;
    const url = safeUrl(r?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = plainText(r.title, MAX_TITLE_CHARS) || new URL(url).hostname;
    const snippet = plainText(r.snippet, MAX_SNIPPET_CHARS);
    out.push({ n: out.length + 1, url, title, ...(snippet ? { snippet } : {}) });
  }
  return out;
}

export function clampLimit(limit: number | undefined): number {
  const n = Math.floor(Number(limit ?? DEFAULT_LIMIT));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

export function cleanQuery(q: unknown): string {
  if (typeof q !== 'string') return '';
  const s = q.replace(/\s+/g, ' ').trim();
  return s.length > MAX_QUERY_CHARS ? s.slice(0, MAX_QUERY_CHARS).trimEnd() : s;
}
