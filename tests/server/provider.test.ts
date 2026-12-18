// OWNER: S04 ai-provider. OpenAI-compatible client against a fake HTTP server started here,
// JSON repair, partial string extraction, provider selection and GET /api/ai/status.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAiProvider, redactSecrets } from '../../server/ai/provider/openai';
import { ProviderError, type StreamChunk } from '../../server/ai/provider/types';
import { parseModelJson, extractPartialStringField } from '../../server/ai/provider/json';
import { getProvider, setProviderOverride, keyRequired } from '../../server/ai/provider/index';
import { MockProvider } from '../../server/ai/provider/mock';
import { startTestServer } from '../helpers/server';
import { ROUTES } from '../../shared/api';
import type { AiStatus } from '../../shared/types';

// ---------------- fake OpenAI server ----------------

interface Seen { path: string; headers: IncomingMessage['headers']; body: any }
type Handler = (req: Seen, res: ServerResponse, n: number) => void | Promise<void>;

let server: Server;
let base = '';
let handler: Handler = (_r, res) => { res.writeHead(500); res.end(); };
let seen: Seen[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body: any = raw;
      try { body = raw ? JSON.parse(raw) : null; } catch { /* keep raw */ }
      const s: Seen = { path: req.url ?? '', headers: req.headers, body };
      seen.push(s);
      void handler(s, res, seen.length);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { seen = []; });

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}
function completion(content: string, usage = { prompt_tokens: 11, completion_tokens: 7 }) {
  return { id: 'x', model: 'fake-model', choices: [{ index: 0, message: { role: 'assistant', content } }], usage };
}
function provider(o: Partial<ConstructorParameters<typeof OpenAiProvider>[0]> = {}) {
  return new OpenAiProvider({ baseUrl: base, apiKey: 'sk-test-secret-123456', model: 'fake-model', timeoutMs: 2000, maxRetryDelayMs: 20, ...o });
}
async function collect(it: AsyncIterable<StreamChunk>) {
  const out: StreamChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}
const user = (text: string) => [{ role: 'user' as const, content: text }];

// ---------------- complete() ----------------

describe('OpenAI-compatible complete()', () => {
  it('sends JSON mode, model, params and the key, and returns text + usage', async () => {
    handler = (_s, res) => json(res, 200, completion('{"say":false}'));
    const r = await provider().complete({ messages: [{ role: 'system', content: 'rules' }, ...user('hi')], json: true, maxTokens: 300, temperature: 0.2 });
    expect(r).toEqual({ text: '{"say":false}', usage: { inputTokens: 11, outputTokens: 7 }, model: 'fake-model' });
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toBe('/v1/chat/completions');
    expect(seen[0].headers.authorization).toBe('Bearer sk-test-secret-123456');
    expect(seen[0].body).toMatchObject({
      model: 'fake-model',
      temperature: 0.2,
      max_tokens: 300,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'hi' }],
    });
  });

  it('omits response_format when json is false, and the auth header when there is no key (local servers)', async () => {
    handler = (_s, res) => json(res, 200, completion('hello'));
    const r = await provider({ apiKey: '' }).complete({ messages: user('hi'), json: false });
    expect(r.text).toBe('hello');
    expect(seen[0].body.response_format).toBeUndefined();
    expect(seen[0].headers.authorization).toBeUndefined();
  });

  it('retries without response_format when the server rejects it with a 400', async () => {
    handler = (s, res) => {
      if (s.body.response_format) json(res, 400, { error: { message: "'response_format.type' must be 'json_schema' or 'text'" } });
      else json(res, 200, completion('```json\n{"text":"ok",}\n```'));
    };
    const r = await provider().complete({ messages: user('hi'), json: true });
    expect(seen).toHaveLength(2);
    expect(seen[0].body.response_format).toEqual({ type: 'json_object' });
    expect(seen[1].body.response_format).toBeUndefined();
    expect(parseModelJson(r.text)).toEqual({ text: 'ok' });
  });

  it('does not loop on an unrelated 400', async () => {
    handler = (_s, res) => json(res, 400, { error: { message: 'model not found' } });
    const err = await provider().complete({ messages: user('hi'), json: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/model not found/);
    expect(seen).toHaveLength(1);
  });

  it('passes image parts through to vision models', async () => {
    handler = (_s, res) => json(res, 200, completion('{}'));
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    await provider().complete({
      json: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url } }] }],
    });
    expect(seen[0].body.messages[0].content).toEqual([{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url } }]);
  });

  it('flattens content parts to text for text-only models', async () => {
    handler = (_s, res) => json(res, 200, completion('{}'));
    await provider({ vision: false }).complete({
      json: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }],
    });
    expect(seen[0].body.messages[0].content).toBe('look');
  });

  it('times out with a ProviderError', async () => {
    handler = () => { /* never answers */ };
    const t0 = Date.now();
    const err = await provider({ timeoutMs: 150 }).complete({ messages: user('hi'), json: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(504);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('a caller abort becomes a ProviderError too', async () => {
    handler = () => { /* never answers */ };
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const err = await provider().complete({ messages: user('hi'), json: true, signal: ac.signal }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(499);
  });

  it('retries a 429 (honouring Retry-After) and then succeeds', async () => {
    handler = (_s, res, n) => {
      if (n === 1) json(res, 429, { error: { message: 'slow down' } }, { 'retry-after': '0' });
      else json(res, 200, completion('done'));
    };
    const r = await provider().complete({ messages: user('hi'), json: false });
    expect(r.text).toBe('done');
    expect(seen).toHaveLength(2);
  });

  it('gives up on a persistent 429 with status 429', async () => {
    handler = (_s, res) => json(res, 429, { error: { message: 'Rate limit reached' } });
    const err = await provider({ maxRetries: 1 }).complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
    expect(seen).toHaveLength(2);
  });

  it('never leaks the key in error messages', async () => {
    handler = (_s, res) => json(res, 401, { error: { message: 'Incorrect API key provided: sk-test-secret-123456.' } });
    const err = await provider().complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(401);
    expect(err.message).not.toContain('sk-test-secret-123456');
    expect(err.message).toContain('[redacted]');
    expect(redactSecrets('key sk-abcdefghijkl here', '')).toBe('key [redacted] here');
  });

  it('maps 5xx and unreachable servers to ProviderError', async () => {
    handler = (_s, res) => json(res, 503, { error: 'overloaded' });
    const e1 = await provider({ maxRetries: 0 }).complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(e1).toBeInstanceOf(ProviderError);
    expect(e1.status).toBe(503);
    const e2 = await new OpenAiProvider({ baseUrl: 'http://127.0.0.1:1/v1', model: 'm', timeoutMs: 2000 })
      .complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(e2).toBeInstanceOf(ProviderError);
    // Port 1 is one fetch() refuses outright: a base URL problem.
    expect(e2.info?.code).toBe('bad_url');
    const closed = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, '127.0.0.1', () => { const port = (srv.address() as AddressInfo).port; srv.close(() => resolve(port)); });
    });
    const e3 = await new OpenAiProvider({ baseUrl: `http://127.0.0.1:${closed}/v1`, model: 'm', timeoutMs: 2000, maxRetries: 0 })
      .complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(e3.info?.code).toBe('unreachable');
    expect(e3.message).toMatch(/ECONNREFUSED/);
  });

  it('tells a bad base URL from a server that is down', async () => {
    const fail = (cause: Error & { code?: string }) => {
      const err = new TypeError('fetch failed', { cause });
      return Promise.reject(err);
    };
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND nope.invalid'), { code: 'ENOTFOUND' });
    const e1 = await new OpenAiProvider({ baseUrl: 'http://nope.invalid/v1', model: 'm', maxRetries: 0, fetch: () => fail(notFound) })
      .complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(e1.info?.code).toBe('bad_url');
    expect(e1.info?.raw).toContain('getaddrinfo ENOTFOUND nope.invalid');
    const e2 = await new OpenAiProvider({ baseUrl: 'not a url', model: 'm', maxRetries: 0 })
      .complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(e2).toBeInstanceOf(ProviderError);
    expect(e2.info?.code).toBe('bad_url');
  });

  it('rejects a non-JSON body with a ProviderError', async () => {
    handler = (_s, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('<html>oops'); };
    const err = await provider().complete({ messages: user('hi'), json: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.info?.code).toBe('bad_reply');
  });

  it('estimates usage when the server sends none', async () => {
    handler = (_s, res) => json(res, 200, { choices: [{ message: { content: 'abcdefgh' } }] });
    const r = await provider().complete({ messages: user('hello there'), json: false });
    expect(r.usage.outputTokens).toBe(2);
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(r.model).toBe('fake-model');
  });
});

// ---------------- stream() ----------------

function sse(res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
}
const chunk = (content: string) => `data: ${JSON.stringify({ model: 'fake-model', choices: [{ index: 0, delta: { content } }] })}\n\n`;

describe('OpenAI-compatible stream()', () => {
  it('yields deltas then one done with usage from the final chunk', async () => {
    handler = async (_s, res) => {
      sse(res);
      res.write(': keep-alive\n\n');
      res.write(chunk('{"text":"Hel'));
      // A line split across writes and a multi-byte character split across TCP chunks.
      const line = Buffer.from(chunk('lo wörld 🌍'));
      const cut = line.indexOf(Buffer.from('ö')) + 1;
      res.write(line.subarray(0, cut));
      await new Promise((r) => setTimeout(r, 20));
      res.write(line.subarray(cut));
      res.write(chunk('"}'));
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 9 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    };
    const out = await collect(provider().stream({ messages: user('hi'), json: true }));
    const deltas = out.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text);
    expect(deltas.join('')).toBe('{"text":"Hello wörld 🌍"}');
    expect(deltas.length).toBe(3);
    const done = out.filter((c) => c.type === 'done');
    expect(done).toHaveLength(1);
    expect(out[out.length - 1].type).toBe('done');
    expect((done[0] as any).result).toEqual({ text: '{"text":"Hello wörld 🌍"}', usage: { inputTokens: 5, outputTokens: 9 }, model: 'fake-model' });
    expect(seen[0].body).toMatchObject({ stream: true, stream_options: { include_usage: true }, response_format: { type: 'json_object' } });
  });

  it('drops stream_options and response_format for servers that reject them', async () => {
    handler = (s, res) => {
      if (s.body.stream_options) return json(res, 400, { error: { message: 'Unrecognized request argument: stream_options' } });
      if (s.body.response_format) return json(res, 400, { error: { message: 'response_format is not supported' } });
      sse(res);
      res.write(chunk('ok'));
      res.end('data: [DONE]\n\n');
    };
    const out = await collect(provider().stream({ messages: user('hi'), json: true }));
    expect(out.map((c) => c.type)).toEqual(['delta', 'done']);
    expect(seen).toHaveLength(3);
    expect(seen[2].body.stream_options).toBeUndefined();
    expect(seen[2].body.response_format).toBeUndefined();
  });

  it('handles a server that ignores stream:true and returns one JSON body', async () => {
    handler = (_s, res) => json(res, 200, completion('whole answer'));
    const out = await collect(provider().stream({ messages: user('hi'), json: false }));
    expect(out).toEqual([
      { type: 'delta', text: 'whole answer' },
      { type: 'done', result: { text: 'whole answer', usage: { inputTokens: 11, outputTokens: 7 }, model: 'fake-model' } },
    ]);
  });

  it('ends cleanly when the stream closes without [DONE]', async () => {
    handler = (_s, res) => { sse(res); res.write(chunk('a')); res.end(chunk('b')); };
    const out = await collect(provider().stream({ messages: user('hi'), json: false }));
    expect(out.map((c) => c.type)).toEqual(['delta', 'delta', 'done']);
    expect((out[2] as any).result.text).toBe('ab');
  });

  it('hides a leading <think> block from reasoning models (stream and complete)', async () => {
    handler = (s, res) => {
      if (!s.body.stream) return json(res, 200, completion('<think>maybe {"say":true}</think>\n{"say":false}'));
      sse(res);
      for (const p of ['<thi', 'nk>let me', ' consider {x}</th', 'ink>\n\nThe ', 'answer.']) res.write(chunk(p));
      res.end('data: [DONE]\n\n');
    };
    const out = await collect(provider().stream({ messages: user('hi'), json: false }));
    const deltas = out.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text).join('');
    expect(deltas).toBe('The answer.');
    expect((out[out.length - 1] as any).result.text).toBe('The answer.');
    const r = await provider().complete({ messages: user('hi'), json: true });
    expect(r.text).toBe('{"say":false}');
    expect(parseModelJson('<think>{"say":true}</think>{"say":false}')).toEqual({ say: false });
  });

  it('passes short answers that merely start like a tag', async () => {
    handler = (_s, res) => { sse(res); res.write(chunk('<')); res.write(chunk('3 ok')); res.end('data: [DONE]\n\n'); };
    const out = await collect(provider().stream({ messages: user('hi'), json: false }));
    expect((out[out.length - 1] as any).result.text).toBe('<3 ok');
  });

  it('an error object mid-stream becomes a ProviderError', async () => {
    handler = (_s, res) => { sse(res); res.write(chunk('a')); res.end(`data: ${JSON.stringify({ error: { message: 'boom' } })}\n\n`); };
    const err = await collect(provider().stream({ messages: user('hi'), json: false })).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
  });

  it('times out mid-stream with a ProviderError', async () => {
    handler = (_s, res) => { sse(res); res.write(chunk('a')); /* then stalls */ };
    const err = await collect(provider({ timeoutMs: 200 }).stream({ messages: user('hi'), json: false })).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(504);
  });

  it('an HTTP error before the stream starts is a ProviderError with its status', async () => {
    handler = (_s, res) => json(res, 429, { error: { message: 'quota' } });
    const err = await collect(provider({ maxRetries: 0 }).stream({ messages: user('hi'), json: false })).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
  });
});

// ---------------- speak() ----------------

describe('OpenAI-compatible speak()', () => {
  it('is offered only with a TTS model and posts to /audio/speech', async () => {
    expect(provider().speak).toBeUndefined();
    handler = (_s, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(Buffer.from([1, 2, 3])); };
    const p = provider({ ttsModel: 'tts-1' });
    const r = await p.speak!('Hello', 'alloy', 1.1);
    expect(r.mime).toBe('audio/mpeg');
    expect([...r.audio]).toEqual([1, 2, 3]);
    expect(seen[0].path).toBe('/v1/audio/speech');
    expect(seen[0].body).toEqual({ model: 'tts-1', input: 'Hello', voice: 'alloy', speed: 1.1, response_format: 'mp3' });
  });
});

// ---------------- JSON repair ----------------

describe('parseModelJson', () => {
  it('parses plain JSON', () => {
    expect(parseModelJson('{"say":false}')).toEqual({ say: false });
  });
  it('handles code fences', () => {
    expect(parseModelJson('```json\n{"say":true,"notes":[]}\n```')).toEqual({ say: true, notes: [] });
    expect(parseModelJson('Sure!\n```\n{"a":1}\n```\nHope that helps.')).toEqual({ a: 1 });
  });
  it('handles prose before and after', () => {
    expect(parseModelJson('Here is my answer: {"text":"Why?","kind":"question"} Thanks.')).toEqual({ text: 'Why?', kind: 'question' });
  });
  it('skips braces in prose that are not JSON', () => {
    expect(parseModelJson('Use {braces} like so: {"a":"b"}')).toEqual({ a: 'b' });
  });
  it('removes trailing commas', () => {
    expect(parseModelJson('{"notes":[{"quote":"x","text":"y",},],}')).toEqual({ notes: [{ quote: 'x', text: 'y' }] });
  });
  it('keeps commas and braces inside strings', () => {
    expect(parseModelJson('{"text":"a, } b,]"}')).toEqual({ text: 'a, } b,]' });
  });
  it('escapes raw newlines inside strings and maps Python literals', () => {
    expect(parseModelJson('{"text":"line one\nline two","say":True,"x":None}')).toEqual({ text: 'line one\nline two', say: true, x: null });
  });
  it('returns null for a truncated object', () => {
    expect(parseModelJson('{"say":true,"notes":[{"quote":"The Great Wall","text":"Is it')).toBeNull();
    expect(parseModelJson('{"a":{"b":1}')).toBeNull();
  });
  it('returns null for nothing usable', () => {
    expect(parseModelJson('')).toBeNull();
    expect(parseModelJson('no json here')).toBeNull();
    expect(parseModelJson('[1,2,3]')).toBeNull();
  });
});

describe('extractPartialStringField', () => {
  it('returns null before the field starts', () => {
    expect(extractPartialStringField('', 'text')).toBeNull();
    expect(extractPartialStringField('{"quote":"abc","te', 'text')).toBeNull();
    expect(extractPartialStringField('{"text"', 'text')).toBeNull();
    expect(extractPartialStringField('{"text": ', 'text')).toBeNull();
  });
  it('returns the text so far, growing with the buffer', () => {
    const full = '{"quote":"x","kind":"question","text":"What would change if it were false?"}';
    let prev = '';
    for (let i = 0; i <= full.length; i++) {
      const v = extractPartialStringField(full.slice(0, i), 'text');
      if (v === null) { expect(prev).toBe(''); continue; }
      expect(v.startsWith(prev)).toBe(true);
      prev = v;
    }
    expect(prev).toBe('What would change if it were false?');
  });
  it('decodes escapes and never emits a half escape', () => {
    expect(extractPartialStringField('{"text":"a\\"b\\\\c\\nd', 'text')).toBe('a"b\\c\nd');
    expect(extractPartialStringField('{"text":"ab\\', 'text')).toBe('ab');
    expect(extractPartialStringField('{"text":"ab\\u00', 'text')).toBe('ab');
    expect(extractPartialStringField('{"text":"caf\\u00e9!', 'text')).toBe('café!');
  });
  it('handles unicode mid-stream, including split surrogate pairs', () => {
    expect(extractPartialStringField('{"text":"ünï 🌍 ok"}', 'text')).toBe('ünï 🌍 ok');
    expect(extractPartialStringField('{"text":"a\\ud83c', 'text')).toBe('a');
    expect(extractPartialStringField('{"text":"a\\ud83c\\udf0d b', 'text')).toBe('a🌍 b');
    expect(extractPartialStringField('{"text":"a\ud83c', 'text')).toBe('a');
  });
  it('matches top-level keys only, not keys or values elsewhere', () => {
    expect(extractPartialStringField('{"quote":"the \\"text\\": trap","text":"real', 'text')).toBe('real');
    expect(extractPartialStringField('{"meta":{"text":"nested"},"text":"top', 'text')).toBe('top');
    expect(extractPartialStringField('{"meta":{"text":"nested"}', 'text')).toBeNull();
  });
  it('tolerates fences and spacing, and ignores non-string values', () => {
    expect(extractPartialStringField('```json\n{ "text" :  "hi th', 'text')).toBe('hi th');
    expect(extractPartialStringField('{"text":null}', 'text')).toBeNull();
  });
});

// ---------------- provider selection + /api/ai/status ----------------

describe('getProvider', () => {
  it('chooses by config, honours the kill switch, keys and per-user overrides', async () => {
    const t = await startTestServer({ AI_PROVIDER: 'none' });
    try {
      const alice = await t.login('alice@example.com');
      const cfg = t.ctx.config;
      const withAi = (ai: Partial<typeof cfg.ai>) => ({ ...t.ctx, config: { ...cfg, ai: { ...cfg.ai, ...ai } } });

      expect(getProvider(withAi({ provider: 'none' }), alice.userId)).toBeNull();
      expect(getProvider(withAi({ provider: 'mock' }), alice.userId)).toBeInstanceOf(MockProvider);
      expect(getProvider(withAi({ provider: 'mock', disabled: true }), alice.userId)).toBeNull();
      // Hosted OpenAI without any key: unavailable. Local endpoint: no key needed.
      expect(getProvider(withAi({ provider: 'openai', apiKey: '', baseUrl: 'https://api.openai.com/v1' }), alice.userId)).toBeNull();
      const local = getProvider(withAi({ provider: 'openai', apiKey: '', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2' }), alice.userId);
      expect(local?.name).toBe('openai');
      expect(local?.model).toBe('llama3.2');

      // The user's own key enables OpenAI, and overrides the server key.
      t.ctx.db.prepare('UPDATE users SET openai_key = ? WHERE id = ?').run('sk-user-own-key-999', alice.userId);
      expect(getProvider(withAi({ provider: 'none', baseUrl: base }), alice.userId)?.name).toBe('openai');
      handler = (_s, res) => json(res, 200, completion('{}'));
      await getProvider(withAi({ provider: 'openai', apiKey: 'sk-server-key-000', baseUrl: base }), alice.userId)!.complete({ messages: user('x'), json: true });
      expect(seen[seen.length - 1].headers.authorization).toBe('Bearer sk-user-own-key-999');
      expect(getProvider(withAi({ provider: 'openai', disabled: true, baseUrl: base }), alice.userId)).toBeNull();

      // Test override wins (but not over the kill switch).
      const fake = new MockProvider();
      setProviderOverride(fake);
      expect(getProvider(withAi({ provider: 'none' }), null)).toBe(fake);
      expect(getProvider(withAi({ disabled: true }), null)).toBeNull();
      setProviderOverride(undefined);
    } finally {
      setProviderOverride(undefined);
      await t.close();
    }
  });

  it('knows which endpoints need a key', () => {
    expect(keyRequired('https://api.openai.com/v1')).toBe(true);
    expect(keyRequired('http://localhost:1234/v1')).toBe(false);
    expect(keyRequired('http://vllm.internal:8000/v1')).toBe(false);
  });
});

describe('GET /api/ai/status', () => {
  it('reports the mock provider, web search, tts and usage', async () => {
    const t = await startTestServer({ TTS_MODEL: 'tts-1' });
    try {
      const a = await t.login('a@example.com');
      const r = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ enabled: true, provider: 'mock', model: 'mock', vision: true, webSearch: true, tts: true, message: null });
      expect(r.body.usage).toMatchObject({ used: 0, limit: null, remaining: null });
      expect(JSON.stringify(r.body)).not.toMatch(/sk-|baseUrl|apiKey/);
      expect((await t.anon.get(ROUTES.aiStatus)).status).toBe(401);
    } finally { await t.close(); }
  });

  it('reflects the kill switch with a calm message', async () => {
    const t = await startTestServer({ AI_DISABLED: '1' });
    try {
      const a = await t.login('a@example.com');
      const r = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(r.body).toMatchObject({ enabled: false, provider: 'none', model: null, webSearch: false, tts: false });
      expect(r.body.message).toMatch(/writing still saves/i);
    } finally { await t.close(); }
  });

  it('no provider, no web search and no TTS when nothing is configured', async () => {
    const t = await startTestServer({ AI_PROVIDER: 'none', SEARCH_PROVIDER: 'none' });
    try {
      const a = await t.login('a@example.com');
      const r = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(r.body).toMatchObject({ enabled: false, provider: 'none', webSearch: false, tts: false });
      expect(r.body.message).toMatch(/Settings/);
      // A user's own key turns it on (OpenAI-compatible at the configured base URL).
      t.ctx.db.prepare('UPDATE users SET openai_key = ? WHERE id = ?').run('sk-own-key-123456', a.userId);
      const r2 = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(r2.body).toMatchObject({ enabled: true, provider: 'openai', message: null });
      expect(JSON.stringify(r2.body)).not.toContain('sk-own-key-123456');
    } finally { await t.close(); }
  });

  it('shows the limit message once the month is used up', async () => {
    const t = await startTestServer({ AI_MONTHLY_LIMIT: '1' });
    try {
      const a = await t.login('a@example.com');
      const { recordUsage } = await import('../../server/ai/usage');
      recordUsage(t.ctx, a.userId, { task: 'ask', counted: true });
      const r = await a.get<AiStatus>(ROUTES.aiStatus);
      expect(r.body.enabled).toBe(true);
      expect(r.body.usage).toMatchObject({ used: 1, limit: 1, remaining: 0 });
      expect(r.body.message).toMatch(/this month/);
    } finally { await t.close(); }
  });
});
