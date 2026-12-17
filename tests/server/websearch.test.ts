// OWNER: S17 web-images. Search providers against fake HTTP servers, plus the mock.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { createServer, type Server, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type Config } from '../../server/config';
import type { Ctx } from '../../server/lib/http';
import { webSearch, webSearchAvailable, formatSources, sourcesToJson, sourcesFromJson } from '../../server/search/index';
import { searchMock, slugify } from '../../server/search/providers';
import { plainText, safeUrl } from '../../server/search/normalize';

type Handler = (req: IncomingMessage, url: URL) => { status?: number; body: unknown; delayMs?: number; raw?: string };

interface Fake { url: string; requests: { url: URL; headers: IncomingMessage['headers'] }[]; handler: Handler; close(): Promise<void> }

async function fakeServer(handler: Handler): Promise<Fake> {
  const fake: Fake = { url: '', requests: [], handler, close: async () => {} };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    fake.requests.push({ url, headers: req.headers });
    const out = fake.handler(req, url);
    const send = () => {
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
      res.end(out.raw ?? JSON.stringify(out.body));
    };
    if (out.delayMs) setTimeout(send, out.delayMs); else send();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  return fake;
}

function ctxWith(search: Partial<Config['search']> & Record<string, unknown>): Ctx {
  const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: '/tmp/nb-websearch' } as NodeJS.ProcessEnv);
  config.search = { provider: 'none', searxngUrl: '', braveKey: '', ...search } as Config['search'];
  return { db: null as never, config, now: Date.now };
}

const SEARXNG_BODY = {
  query: 'great wall moon',
  results: [
    { url: 'https://en.example.org/wiki/Great_Wall', title: 'Great Wall of <b>China</b>', content: 'It is <em>not</em> visible &amp; never was from the Moon.', engine: 'x' },
    { url: 'javascript:alert(1)', title: 'bad', content: 'dropped' },
    { url: 'https://user:pw@example.com/x', title: 'creds', content: 'dropped' },
    { url: 'https://en.example.org/wiki/Great_Wall', title: 'duplicate', content: 'dropped' },
    { url: 'https://space.example.net/myths', title: '', content: '' },
    { url: 'https://c.example.com/3', title: 'Third', content: 'three' },
    { url: 'https://c.example.com/4', title: 'Fourth', content: 'four' },
    { url: 'https://c.example.com/5', title: 'Fifth', content: 'five' },
    { url: 'https://c.example.com/6', title: 'Sixth', content: 'six' },
  ],
};

const BRAVE_BODY = {
  type: 'search',
  web: {
    results: [
      { url: 'https://brave.example.com/a', title: 'Alpha &quot;quoted&quot;', description: 'The <strong>first</strong> result.' },
      { url: 'ftp://brave.example.com/b', title: 'not http', description: 'dropped' },
      { url: 'https://brave.example.com/c', title: 'Gamma', description: 'Third&#39;s snippet &#x2014; done' },
    ],
  },
};

describe('SearXNG adapter', () => {
  let fake: Fake;
  beforeAll(async () => { fake = await fakeServer(() => ({ body: SEARXNG_BODY })); });
  afterAll(async () => { await fake.close(); });

  it('queries /search with format=json and parses results into numbered, clean sources', async () => {
    const ctx = ctxWith({ provider: 'searxng', searxngUrl: fake.url + '/' });
    expect(webSearchAvailable(ctx)).toBe(true);
    const sources = await webSearch(ctx, '  great   wall moon ');
    const req = fake.requests.at(-1)!;
    expect(req.url.pathname).toBe('/search');
    expect(req.url.searchParams.get('q')).toBe('great wall moon');
    expect(req.url.searchParams.get('format')).toBe('json');
    expect(sources).toHaveLength(5);
    expect(sources[0]).toEqual({
      n: 1,
      url: 'https://en.example.org/wiki/Great_Wall',
      title: 'Great Wall of China',
      snippet: 'It is not visible & never was from the Moon.',
    });
    // Empty title falls back to the host; empty snippet is omitted.
    expect(sources[1]).toEqual({ n: 2, url: 'https://space.example.net/myths', title: 'space.example.net' });
    expect(sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5]);
    expect(sources.some((s) => s.url.startsWith('javascript:') || s.url.includes('@'))).toBe(false);
  });

  it('honours limit (capped at 10)', async () => {
    const ctx = ctxWith({ provider: 'searxng', searxngUrl: fake.url });
    expect(await webSearch(ctx, 'x', { limit: 2 })).toHaveLength(2);
    expect((await webSearch(ctx, 'x', { limit: 50 })).length).toBeLessThanOrEqual(10);
  });

  it('returns [] on HTTP errors, bad JSON, timeouts and aborts (never throws)', async () => {
    const ctx = ctxWith({ provider: 'searxng', searxngUrl: fake.url });
    fake.handler = () => ({ status: 403, body: { error: 'json disabled' } });
    expect(await webSearch(ctx, 'q')).toEqual([]);
    fake.handler = () => ({ raw: '<html>not json</html>', body: null });
    expect(await webSearch(ctx, 'q')).toEqual([]);
    fake.handler = () => ({ body: { results: 'nope' } });
    expect(await webSearch(ctx, 'q')).toEqual([]);
    fake.handler = () => ({ body: SEARXNG_BODY, delayMs: 500 });
    const t0 = Date.now();
    expect(await webSearch(ctx, 'q', { timeoutMs: 100 })).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(450);
    const ac = new AbortController();
    ac.abort();
    expect(await webSearch(ctx, 'q', { signal: ac.signal })).toEqual([]);
    fake.handler = () => ({ body: SEARXNG_BODY });
  });

  it('is unavailable without a URL, and an unreachable host gives []', async () => {
    expect(webSearchAvailable(ctxWith({ provider: 'searxng', searxngUrl: '' }))).toBe(false);
    expect(await webSearch(ctxWith({ provider: 'searxng', searxngUrl: '' }), 'q')).toEqual([]);
    expect(await webSearch(ctxWith({ provider: 'searxng', searxngUrl: 'http://127.0.0.1:1' }), 'q')).toEqual([]);
  });
});

describe('Brave adapter', () => {
  let fake: Fake;
  beforeAll(async () => { fake = await fakeServer(() => ({ body: BRAVE_BODY })); });
  afterAll(async () => { await fake.close(); });

  it('sends the subscription token and parses web.results', async () => {
    const ctx = ctxWith({ provider: 'brave', braveKey: 'test-brave-key', braveUrl: fake.url + '/res/v1/web/search' });
    expect(webSearchAvailable(ctx)).toBe(true);
    const sources = await webSearch(ctx, 'alpha gamma', { limit: 3 });
    const req = fake.requests.at(-1)!;
    expect(req.url.pathname).toBe('/res/v1/web/search');
    expect(req.url.searchParams.get('q')).toBe('alpha gamma');
    expect(req.headers['x-subscription-token']).toBe('test-brave-key');
    expect(req.headers.accept).toBe('application/json');
    expect(sources).toEqual([
      { n: 1, url: 'https://brave.example.com/a', title: 'Alpha "quoted"', snippet: 'The first result.' },
      { n: 2, url: 'https://brave.example.com/c', title: 'Gamma', snippet: "Third's snippet — done" },
    ]);
  });

  it('can be pointed at a fake host with BRAVE_SEARCH_URL', async () => {
    const prev = process.env.BRAVE_SEARCH_URL;
    process.env.BRAVE_SEARCH_URL = fake.url + '/custom';
    try {
      const sources = await webSearch(ctxWith({ provider: 'brave', braveKey: 'k' }), 'alpha');
      expect(fake.requests.at(-1)!.url.pathname).toBe('/custom');
      expect(sources[0].url).toBe('https://brave.example.com/a');
    } finally {
      if (prev === undefined) delete process.env.BRAVE_SEARCH_URL; else process.env.BRAVE_SEARCH_URL = prev;
    }
  });

  it('is unavailable without a key, and a 401 gives []', async () => {
    expect(webSearchAvailable(ctxWith({ provider: 'brave', braveKey: '' }))).toBe(false);
    fake.handler = () => ({ status: 401, body: { error: 'bad key' } });
    expect(await webSearch(ctxWith({ provider: 'brave', braveKey: 'k', braveUrl: fake.url }), 'q')).toEqual([]);
    fake.handler = () => ({ body: BRAVE_BODY });
  });
});

describe('mock provider', () => {
  it('returns two fixed sources derived from the query, deterministically', async () => {
    const ctx = ctxWith({ provider: 'mock' });
    expect(webSearchAvailable(ctx)).toBe(true);
    const a = await webSearch(ctx, 'Is the Great Wall visible from the Moon?');
    const b = await webSearch(ctx, 'Is the Great Wall visible from the Moon?');
    expect(a).toEqual(b);
    expect(a).toHaveLength(2);
    expect(a[0].n).toBe(1);
    expect(a[1].n).toBe(2);
    expect(a[0].url).toBe('https://example.org/search/is-the-great-wall-visible-from-the-moon');
    expect(a[1].url.startsWith('https://example.org/search/is-the-great-wall-visible-from-the-moon/')).toBe(true);
    expect(a[0].title).toContain('Great Wall');
    expect(await webSearch(ctx, 'x', { limit: 1 })).toHaveLength(1);
  });

  it('slugs are url-safe for any input', () => {
    expect(slugify('Café — über <script>')).toBe('cafe-uber-script');
    expect(slugify('???')).toBe('query');
    expect(searchMock('日本語')[0].url).toBe('https://example.org/search/query');
  });

  it('empty queries and provider none return []', async () => {
    expect(await webSearch(ctxWith({ provider: 'mock' }), '   ')).toEqual([]);
    const none = ctxWith({ provider: 'none' });
    expect(webSearchAvailable(none)).toBe(false);
    expect(await webSearch(none, 'anything')).toEqual([]);
  });
});

describe('formatting and persistence', () => {
  it('formatSources produces the WEB_RESULTS block', () => {
    expect(formatSources([
      { n: 1, url: 'https://a.example', title: 'A', snippet: 'aaa' },
      { n: 2, url: 'https://b.example', title: 'B' },
    ])).toBe('[1] A — https://a.example\naaa\n\n[2] B — https://b.example');
  });

  it('sources round-trip through JSON and bad stored data is dropped', () => {
    const src = [{ n: 1, url: 'https://a.example/', title: 'A', snippet: 's' }];
    expect(sourcesFromJson(sourcesToJson(src))).toEqual(src);
    expect(sourcesFromJson('not json')).toEqual([]);
    expect(sourcesFromJson(null)).toEqual([]);
    expect(sourcesFromJson(JSON.stringify([{ n: 1, url: 'javascript:x', title: 'x' }, { n: 0, url: 'https://ok.example', title: 'x' }, { n: 2, url: 'https://ok.example', title: '<b>T</b>' }])))
      .toEqual([{ n: 2, url: 'https://ok.example/', title: 'T' }]);
  });

  it('normalisers', () => {
    expect(plainText('a<br/>b &lt;tag&gt; &#0; &bogus;', 100)).toBe('ab <tag> &#0; &bogus;');
    expect(plainText('x'.repeat(50), 10)).toHaveLength(10);
    expect(safeUrl('data:text/html,hi')).toBeNull();
    expect(safeUrl('https://ok.example/path?q=1')).toBe('https://ok.example/path?q=1');
  });
});
