// The keyless Wikipedia search provider, against an injected fetch (no network).
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, ConfigError, type Config } from '../../server/config';
import type { Ctx } from '../../server/lib/http';
import { webSearch, webSearchAvailable } from '../../server/search/index';
import { MAX_RESPONSE_BYTES } from '../../server/search/providers';
import {
  resetWikipediaCooldown, searchWikipedia, wikipediaArticleUrl, wikipediaCoolingDown, wikipediaUserAgent,
  WIKIPEDIA_COOLDOWN_MS, WIKIPEDIA_DEFAULT_API_URL,
} from '../../server/search/wikipedia';

interface Call { url: URL; headers: Record<string, string>; redirect?: RequestRedirect }

function fakeFetch(reply: (url: URL) => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
    return reply(url);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const BODY = {
  batchcomplete: true,
  query: {
    searchinfo: { totalhits: 3 },
    search: [
      { ns: 0, title: 'Great Wall of China', pageid: 5094570, snippet: 'The <span class="searchmatch">Great</span> <span class="searchmatch">Wall</span> &quot;is not&quot; visible' },
      { ns: 0, title: 'AC/DC', pageid: 1, snippet: 'An Australian rock band' },
      { ns: 0, title: 'What? #1 & more', pageid: 2, snippet: '' },
      { ns: 0, title: 'Bad\u0007title', pageid: 3, snippet: 'dropped' },
      { ns: 0, pageid: 4, snippet: 'no title, dropped' },
    ],
  },
};

function ctxWith(search: Partial<Config['search']>): Ctx {
  const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: '/tmp/nb-wikipedia' } as NodeJS.ProcessEnv);
  config.search = { provider: 'wikipedia', searxngUrl: '', braveKey: '', wikipediaUrl: WIKIPEDIA_DEFAULT_API_URL, ...search };
  return { db: null as never, config, now: Date.now };
}

afterEach(() => resetWikipediaCooldown());

describe('Wikipedia search provider', () => {
  it('asks the MediaWiki search API with a descriptive User-Agent and builds article URLs from titles', async () => {
    const f = fakeFetch(() => json(BODY));
    const sources = await webSearch(ctxWith({}), '  great   wall ', { fetchImpl: f.fetchImpl, limit: 5 });
    expect(f.calls).toHaveLength(1);
    const { url, headers, redirect } = f.calls[0];
    expect(`${url.origin}${url.pathname}`).toBe('https://en.wikipedia.org/w/api.php');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      action: 'query', list: 'search', srsearch: 'great wall', srlimit: '5', format: 'json', formatversion: '2',
    });
    expect(headers['User-Agent']).toMatch(/^Stashify\/[\w.+-]+ \(https:\/\/github\.com\/harshil-darji\/stashify\.dev\)$/);
    expect(headers['User-Agent']).toBe(wikipediaUserAgent());
    expect(redirect).toBe('error');
    expect(sources).toEqual([
      { n: 1, url: 'https://en.wikipedia.org/wiki/Great_Wall_of_China', title: 'Great Wall of China', snippet: 'The Great Wall "is not" visible' },
      { n: 2, url: 'https://en.wikipedia.org/wiki/AC%2FDC', title: 'AC/DC', snippet: 'An Australian rock band' },
      { n: 3, url: 'https://en.wikipedia.org/wiki/What%3F_%231_%26_more', title: 'What? #1 & more' },
    ]);
    expect(webSearchAvailable(ctxWith({}))).toBe(true);
  });

  it('uses another wiki when WIKIPEDIA_API_URL points at one', async () => {
    const f = fakeFetch(() => json(BODY));
    const sources = await webSearch(ctxWith({ wikipediaUrl: 'https://de.wikipedia.org/w/api.php' }), 'mauer', { fetchImpl: f.fetchImpl });
    expect(f.calls[0].url.host).toBe('de.wikipedia.org');
    expect(sources[0].url).toBe('https://de.wikipedia.org/wiki/Great_Wall_of_China');
  });

  it('returns [] for no hits and for unexpected shapes', async () => {
    for (const body of [{ query: { search: [] } }, {}, { query: { search: 'x' } }, []]) {
      const f = fakeFetch(() => json(body));
      expect(await webSearch(ctxWith({}), 'nothing here', { fetchImpl: f.fetchImpl })).toEqual([]);
    }
  });

  it('returns [] for bad JSON and for an oversize answer', async () => {
    const bad = fakeFetch(() => json('{"query": {"search": [', 200));
    expect(await webSearch(ctxWith({}), 'q', { fetchImpl: bad.fetchImpl })).toEqual([]);
    const big = fakeFetch(() => json('x'.repeat(MAX_RESPONSE_BYTES + 1)));
    expect(await webSearch(ctxWith({}), 'q', { fetchImpl: big.fetchImpl })).toEqual([]);
    const declared = fakeFetch(() => json(BODY, 200, { 'content-length': String(MAX_RESPONSE_BYTES + 10) }));
    expect(await webSearch(ctxWith({}), 'q', { fetchImpl: declared.fetchImpl })).toEqual([]);
    // None of these is the API refusing us, so no pause.
    expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL)).toBe(false);
  });

  it('pauses after a 429 and makes no request until the pause ends', async () => {
    const f = fakeFetch(() => json({ error: 'slow down' }, 429));
    expect(await webSearch(ctxWith({}), 'first', { fetchImpl: f.fetchImpl })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL)).toBe(true);
    expect(await webSearch(ctxWith({}), 'second', { fetchImpl: f.fetchImpl })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL, Date.now() + WIKIPEDIA_COOLDOWN_MS + 1)).toBe(false);
    // Another wiki is not paused.
    const other = fakeFetch(() => json(BODY));
    expect(await webSearch(ctxWith({ wikipediaUrl: 'https://fr.wikipedia.org/w/api.php' }), 'q', { fetchImpl: other.fetchImpl })).toHaveLength(3);
  });

  it('pauses after a 403 or 5xx too, longer when Retry-After asks, but not after a 404', async () => {
    for (const status of [403, 500, 503]) {
      resetWikipediaCooldown();
      const f = fakeFetch(() => json({}, status));
      expect(await searchWikipedia('q', { limit: 5, signal: AbortSignal.timeout(1000), fetchImpl: f.fetchImpl }).catch(() => 'threw')).toBe('threw');
      expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL)).toBe(true);
      expect(await searchWikipedia('q', { limit: 5, signal: AbortSignal.timeout(1000), fetchImpl: f.fetchImpl })).toEqual([]);
    }
    resetWikipediaCooldown();
    const later = fakeFetch(() => json({}, 429, { 'retry-after': '300' }));
    await webSearch(ctxWith({}), 'q', { fetchImpl: later.fetchImpl });
    expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL, Date.now() + WIKIPEDIA_COOLDOWN_MS + 1000)).toBe(true);
    resetWikipediaCooldown();
    const missing = fakeFetch(() => json({}, 404));
    await webSearch(ctxWith({}), 'q', { fetchImpl: missing.fetchImpl });
    expect(wikipediaCoolingDown(WIKIPEDIA_DEFAULT_API_URL)).toBe(false);
  });

  it('builds article URLs only from plain titles', () => {
    const api = 'https://en.wikipedia.org/w/api.php';
    expect(wikipediaArticleUrl(api, 'C++')).toBe('https://en.wikipedia.org/wiki/C%2B%2B');
    expect(wikipediaArticleUrl(api, '../../evil?x=1')).toBe('https://en.wikipedia.org/wiki/..%2F..%2Fevil%3Fx%3D1');
    expect(wikipediaArticleUrl(api, '')).toBeNull();
    expect(wikipediaArticleUrl(api, 42)).toBeNull();
    expect(wikipediaArticleUrl(api, 'line\nbreak')).toBeNull();
    expect(wikipediaArticleUrl('javascript:alert(1)', 'X')).toBeNull();
  });

  it('reads SEARCH_PROVIDER=wikipedia and WIKIPEDIA_API_URL', () => {
    const c = loadConfig({ SEARCH_PROVIDER: 'Wikipedia', WIKIPEDIA_API_URL: 'https://de.wikipedia.org/w/api.php' } as NodeJS.ProcessEnv);
    expect(c.search.provider).toBe('wikipedia');
    expect(c.search.wikipediaUrl).toBe('https://de.wikipedia.org/w/api.php');
    expect(loadConfig({} as NodeJS.ProcessEnv).search.wikipediaUrl).toBe(WIKIPEDIA_DEFAULT_API_URL);
    expect(() => loadConfig({ WIKIPEDIA_API_URL: 'ftp://x/api.php' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => loadConfig({ WIKIPEDIA_API_URL: 'not a url' } as NodeJS.ProcessEnv)).toThrow(/WIKIPEDIA_API_URL/);
  });
});
