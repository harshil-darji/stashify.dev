// SEARCH_PROVIDER=auto, the zero-setup default: the owner's command-line AI tool searches when it
// has its own web search, the keyless Wikipedia search answers otherwise or when that fails, and
// an explicit provider always wins. The CLI is Plush's fake CLI and Wikipedia is a local stub or
// an injected fetch: nothing here reaches the network.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig, type Config } from '../../server/config';
import type { Ctx } from '../../server/lib/http';
import { searchRoute, webSearch, webSearchAvailable } from '../../server/search/index';
import { resetWikipediaCooldown } from '../../server/search/wikipedia';
import { CLI_ADAPTER_IDS, RunLimiter, createCliProvider, type CliProvider } from '../../server/ai/provider/cli';
import { MockProvider } from '../../server/ai/provider/mock';
import { getProvider, setProviderOverride } from '../../server/ai/provider/index';
import type { AiProvider } from '../../server/ai/provider/types';
import type { AiStatus } from '../../shared/types';
import type { AiStreamEvent } from '../../shared/ai';
import { ROUTES } from '../../shared/api';
import type { CliEngine } from '../../shared/aiEngine';
import { insertNoteRow, startTestServer } from '../helpers/server';

const FAKE = resolve(__dirname, '../harness/fake-cli.mjs');
const FIXTURES = resolve(__dirname, '../harness/fixtures');
const WIKI_BODY = { query: { search: [{ title: 'Great Wall of China', snippet: 'A <span class="searchmatch">wall</span>' }] } };

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'search-auto-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => resetWikipediaCooldown());

function ctxWith(provider: Config['search']['provider'], extra: Partial<Config['search']> = {}): Ctx {
  const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: dir } as NodeJS.ProcessEnv);
  config.search = { ...config.search, provider, searxngUrl: 'http://searx.invalid', braveKey: 'k', ...extra };
  return { db: null as never, config, now: Date.now };
}

function cli(engine: CliEngine, env: Record<string, string>): CliProvider {
  const bins = Object.fromEntries(CLI_ADAPTER_IDS.filter((id) => id !== 'acp').map((id) => [id, FAKE]));
  const p = createCliProvider(engine, { bins, limiter: new RunLimiter(2), env: { ...process.env, FAKE_CLI_LOG: join(dir, `${engine.slice(4)}.log`), ...env } });
  if (!p) throw new Error(engine);
  return p;
}

function wikiFetch(): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(JSON.stringify(WIKI_BODY), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const WIKI_SOURCE = { n: 1, url: 'https://en.wikipedia.org/wiki/Great_Wall_of_China', title: 'Great Wall of China', snippet: 'A wall' };

describe('config', () => {
  it('defaults to auto, reads off as none, and keeps explicit providers', () => {
    expect(loadConfig({} as NodeJS.ProcessEnv).search.provider).toBe('auto');
    expect(loadConfig({ SEARCH_PROVIDER: '' } as NodeJS.ProcessEnv).search.provider).toBe('auto');
    expect(loadConfig({ SEARCH_PROVIDER: 'AUTO' } as NodeJS.ProcessEnv).search.provider).toBe('auto');
    expect(loadConfig({ SEARCH_PROVIDER: 'off' } as NodeJS.ProcessEnv).search.provider).toBe('none');
    expect(loadConfig({ SEARCH_PROVIDER: 'none' } as NodeJS.ProcessEnv).search.provider).toBe('none');
    for (const p of ['brave', 'searxng', 'wikipedia', 'mock']) expect(loadConfig({ SEARCH_PROVIDER: p } as NodeJS.ProcessEnv).search.provider).toBe(p);
    expect(loadConfig({} as NodeJS.ProcessEnv).search.cliTimeoutMs).toBe(60000);
    expect(loadConfig({ SEARCH_CLI_TIMEOUT_MS: '9000' } as NodeJS.ProcessEnv).search.cliTimeoutMs).toBe(9000);
    expect(() => loadConfig({ SEARCH_CLI_TIMEOUT_MS: '0' } as NodeJS.ProcessEnv)).toThrow(/SEARCH_CLI_TIMEOUT_MS/);
  });

  it('auto is always available; none is not', () => {
    expect(webSearchAvailable(ctxWith('auto'))).toBe(true);
    expect(webSearchAvailable(ctxWith('none'))).toBe(false);
  });
});

describe('choosing a search', () => {
  it('auto picks the engine\'s own search only for a CLI that has one', () => {
    const ctx = ctxWith('auto');
    expect(searchRoute(ctx, cli('cli:claude', {}))).toBe('cli');
    expect(searchRoute(ctx, cli('cli:codex', {}))).toBe('cli');
    expect(searchRoute(ctx, cli('cli:grok', {}))).toBe('wikipedia');
    expect(searchRoute(ctx, cli('cli:gemini', {}))).toBe('wikipedia');
    expect(searchRoute(ctx, new MockProvider())).toBe('wikipedia');
    expect(searchRoute(ctx, null)).toBe('wikipedia');
    expect(searchRoute(ctx)).toBe('wikipedia');
  });

  it('an explicit provider wins over the engine\'s own search', () => {
    const claude = cli('cli:claude', {});
    for (const p of ['brave', 'searxng', 'wikipedia', 'mock', 'none'] as const) expect(searchRoute(ctxWith(p), claude)).toBe(p);
  });
});

describe('auto web search', () => {
  it('searches through Claude Code when it is the engine, without touching Wikipedia', async () => {
    const f = wikiFetch();
    const sources = await webSearch(ctxWith('auto'), 'great wall visible from moon', {
      provider: cli('cli:claude', { FAKE_CLI_FIXTURE: join(FIXTURES, 'claude-websearch.jsonl') }),
      fetchImpl: f.fetchImpl,
      limit: 5,
    });
    expect(sources.map((s) => s.url)).toEqual(['https://www.example.com/great-wall-myth', 'https://science.example.org/moon-view']);
    expect(sources[0]).toMatchObject({ n: 1, title: 'Is the Great Wall visible from space?' });
    expect(f.calls).toEqual([]);
  });

  it('falls back to Wikipedia when the tool fails, answers without searching or finds nothing', async () => {
    const failing = [
      cli('cli:claude', { FAKE_CLI_BEHAVIOR: 'auth' }),
      cli('cli:claude', { FAKE_CLI_REPLY: '{"results":[{"url":"https://made.up/"}]}' }),
      cli('cli:claude', { FAKE_CLI_FIXTURE: join(FIXTURES, 'claude-denied.jsonl') }),
    ];
    for (const provider of failing) {
      const f = wikiFetch();
      expect(await webSearch(ctxWith('auto'), 'great wall', { provider, fetchImpl: f.fetchImpl })).toEqual([WIKI_SOURCE]);
      expect(f.calls).toHaveLength(1);
    }
    // A search that ran but kept no usable result also falls back.
    const empty: AiProvider = {
      ...new MockProvider(),
      name: 'cli:claude', model: 'm', vision: false,
      complete: async () => { throw new Error('unused'); },
      stream: () => { throw new Error('unused'); },
      canSearchWeb: true,
      searchWeb: async () => [{ url: 'javascript:alert(1)', title: 'x' }],
    };
    const f = wikiFetch();
    expect(await webSearch(ctxWith('auto'), 'great wall', { provider: empty, fetchImpl: f.fetchImpl })).toEqual([WIKI_SOURCE]);
  });

  it('a timed-out tool falls back within its own time limit', async () => {
    const f = wikiFetch();
    const t0 = Date.now();
    const sources = await webSearch(ctxWith('auto', { cliTimeoutMs: 300 }), 'great wall', {
      provider: cli('cli:claude', { FAKE_CLI_BEHAVIOR: 'hang', FAKE_CLI_SLEEP_MS: '20000' }),
      fetchImpl: f.fetchImpl,
    });
    expect(sources).toEqual([WIKI_SOURCE]);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('stops without a fallback when the asker goes away', async () => {
    const f = wikiFetch();
    const ac = new AbortController();
    const run = webSearch(ctxWith('auto'), 'great wall', {
      provider: cli('cli:claude', { FAKE_CLI_BEHAVIOR: 'hang', FAKE_CLI_SLEEP_MS: '20000' }),
      fetchImpl: f.fetchImpl,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 200);
    expect(await run).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('goes straight to Wikipedia for an engine without its own search', async () => {
    const f = wikiFetch();
    const grok = cli('cli:grok', { FAKE_CLI_REPLY: 'should not run' });
    expect(await webSearch(ctxWith('auto'), 'great wall', { provider: grok, fetchImpl: f.fetchImpl })).toEqual([WIKI_SOURCE]);
    expect(await webSearch(ctxWith('auto'), 'great wall', { provider: new MockProvider(), fetchImpl: f.fetchImpl })).toEqual([WIKI_SOURCE]);
    expect(f.calls).toHaveLength(2);
  });

  it('explicit providers never run the tool', async () => {
    const claude = cli('cli:claude', { FAKE_CLI_FIXTURE: join(FIXTURES, 'claude-websearch.jsonl') });
    const mock = await webSearch(ctxWith('mock'), 'great wall', { provider: claude });
    expect(mock[0].url).toBe('https://example.org/search/great-wall');
    const f = wikiFetch();
    expect(await webSearch(ctxWith('none'), 'great wall', { provider: claude, fetchImpl: f.fetchImpl })).toEqual([]);
    expect(f.calls).toEqual([]);
  });
});

describe('a server left on the defaults', () => {
  let stub: Server;
  let stubUrl = '';
  const hits: URL[] = [];
  beforeAll(async () => {
    stub = createServer((req, res) => {
      hits.push(new URL(req.url ?? '/', 'http://x'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(WIKI_BODY));
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
    stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/w/api.php`;
  });
  afterAll(async () => {
    stub.closeAllConnections();
    await new Promise<void>((r) => stub.close(() => r()));
    setProviderOverride(undefined);
  });

  it('turns the web toggle on and answers a web question with Wikipedia sources', async () => {
    const t = await startTestServer({ SEARCH_PROVIDER: '', WIKIPEDIA_API_URL: stubUrl });
    try {
      expect(t.config.search.provider).toBe('auto');
      const a = await t.login('auto-search@example.com');
      const status = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(status.body.webSearch).toBe(true);
      setProviderOverride(getProvider(t.ctx, a.userId));
      const id = insertNoteRow(t.ctx, a.userId);
      const res = await a.fetch(`/api/notes/${id}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: `msg_auto_${Date.now().toString(36)}_abcdef`, noteText: 'Trip notes.', title: 'Trip', text: 'How long is the Great Wall?', web: true }),
      });
      const raw = await res.text();
      const events = raw.split('\n\n').map((f) => f.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')).filter(Boolean).map((d) => JSON.parse(d) as AiStreamEvent);
      const sources = events.find((e): e is Extract<AiStreamEvent, { type: 'sources' }> => e.type === 'sources');
      expect(sources?.sources).toEqual([{ ...WIKI_SOURCE, url: `${new URL(stubUrl).origin}/wiki/Great_Wall_of_China` }]);
      expect(hits.at(-1)?.searchParams.get('srsearch')).toBe('How long is the Great Wall?');
    } finally {
      setProviderOverride(undefined);
      await t.close();
    }
  });
});
