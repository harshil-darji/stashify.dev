// OWNER: Slice C. Native tool calling in the OpenAI-compatible provider, against a fake
// OpenAI server started here: request shape, message mapping, streamed tool-call assembly from
// fragmented SSE, and the fallback when an endpoint rejects `tools`.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAiProvider, ToolCallAssembler } from '../../server/ai/provider/openai';
import type { ChatMsg, StreamChunk, ToolSpec } from '../../server/ai/provider/types';

interface Seen { path: string; body: any }
type Handler = (req: Seen, res: ServerResponse, n: number) => void;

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
      const s: Seen = { path: req.url ?? '', body: raw ? JSON.parse(raw) : null };
      seen.push(s);
      handler(s, res, seen.length);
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

const SECRET = 'sk-test-secret-tools-987654';
function provider() {
  return new OpenAiProvider({ baseUrl: base, apiKey: SECRET, model: 'fake-model', timeoutMs: 2000, maxRetryDelayMs: 20 });
}
function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
/** Writes each chunk as its own SSE frame, flushing between them, so frames arrive split. */
function sse(res: ServerResponse, chunks: unknown[], raw: string[] = []) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  for (const r of raw) res.write(r);
  res.end('data: [DONE]\n\n');
}
async function collect(it: AsyncIterable<StreamChunk>) {
  const out: StreamChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

const TOOLS: ToolSpec[] = [
  { name: 'fake_notes__search_notes', description: 'Search notes', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'fake_notes__create_page', description: 'Create a page', parameters: { type: 'object', properties: { title: { type: 'string' } } } },
];
const msgs: ChatMsg[] = [{ role: 'system', content: 'rules' }, { role: 'user', content: 'find tides' }];

describe('tool calling: request shape', () => {
  it('advertises tools and the tool flag', () => {
    expect(provider().tools).toBe(true);
  });

  it('sends tools as functions with tool_choice, and only when given', async () => {
    handler = (_s, res) => json(res, 200, { model: 'fake-model', choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] });
    const r = await provider().complete({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'auto' });
    expect(seen[0].body.tools).toEqual([
      { type: 'function', function: { name: TOOLS[0].name, description: 'Search notes', parameters: TOOLS[0].parameters } },
      { type: 'function', function: { name: TOOLS[1].name, description: 'Create a page', parameters: TOOLS[1].parameters } },
    ]);
    expect(seen[0].body.tool_choice).toBe('auto');
    expect(r.finishReason).toBe('stop');
    expect(r.toolCalls).toBeUndefined();
    expect(r.toolsUnsupported).toBeUndefined();

    const plain = await provider().complete({ messages: msgs, json: false });
    expect(seen[1].body.tools).toBeUndefined();
    expect(seen[1].body.tool_choice).toBeUndefined();
    expect(plain).toEqual({ text: 'hi', usage: expect.any(Object), model: 'fake-model' });
  });

  it("passes toolChoice 'none' through", async () => {
    handler = (_s, res) => json(res, 200, { choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] });
    await provider().complete({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'none' });
    expect(seen[0].body.tool_choice).toBe('none');
  });

  it('maps assistant tool calls and tool results to the wire format', async () => {
    handler = (_s, res) => json(res, 200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    const history: ChatMsg[] = [
      ...msgs,
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_a', name: TOOLS[0].name, arguments: '{"query":"tides"}' }] },
      { role: 'tool', toolCallId: 'call_a', content: 'Found: Field notes about tides' },
      { role: 'assistant', content: 'Let me look.', toolCalls: [{ id: 'call_b', name: TOOLS[1].name, arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_b', content: [{ type: 'text', text: 'declined' }] },
    ];
    await provider().complete({ messages: history, json: false, tools: TOOLS });
    expect(seen[0].body.messages.slice(2)).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_a', type: 'function', function: { name: TOOLS[0].name, arguments: '{"query":"tides"}' } }] },
      { role: 'tool', tool_call_id: 'call_a', content: 'Found: Field notes about tides' },
      { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'call_b', type: 'function', function: { name: TOOLS[1].name, arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_b', content: 'declined' },
    ]);
  });
});

describe('tool calling: complete()', () => {
  it('reads tool_calls and finish_reason from the message', async () => {
    handler = (_s, res) => json(res, 200, {
      model: 'fake-model',
      choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: TOOLS[0].name, arguments: '{"query":"tides"}' } }] }, finish_reason: 'tool_calls' }],
    });
    const r = await provider().complete({ messages: msgs, json: false, tools: TOOLS });
    expect(r.text).toBe('');
    expect(r.finishReason).toBe('tool_calls');
    expect(r.toolCalls).toEqual([{ id: 'call_1', name: TOOLS[0].name, arguments: '{"query":"tides"}' }]);
  });

  it("treats calls under finish_reason 'stop' as tool calls and stringifies object arguments", async () => {
    handler = (_s, res) => json(res, 200, {
      choices: [{ message: { content: '', tool_calls: [{ function: { name: TOOLS[0].name, arguments: { query: 'x' } } }] }, finish_reason: 'stop' }],
    });
    const r = await provider().complete({ messages: msgs, json: false, tools: TOOLS });
    expect(r.finishReason).toBe('tool_calls');
    expect(r.toolCalls).toEqual([{ id: 'call_0', name: TOOLS[0].name, arguments: '{"query":"x"}' }]);
  });

  it('retries once without tools when the endpoint rejects them, and says so', async () => {
    handler = (s, res) => {
      if (s.body.tools) json(res, 400, { error: { message: `This model does not support tools. key=${SECRET}` } });
      else json(res, 200, { choices: [{ message: { content: 'plain answer' }, finish_reason: 'stop' }] });
    };
    const r = await provider().complete({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'auto' });
    expect(seen).toHaveLength(2);
    expect(seen[1].body.tools).toBeUndefined();
    expect(seen[1].body.tool_choice).toBeUndefined();
    expect(r).toMatchObject({ text: 'plain answer', toolsUnsupported: true, finishReason: 'stop' });
    expect(r.toolCalls).toBeUndefined();
  });

  it('does not drop tools for an unrelated 400', async () => {
    handler = (_s, res) => json(res, 400, { error: { message: 'context length exceeded' } });
    await expect(provider().complete({ messages: msgs, json: false, tools: TOOLS })).rejects.toMatchObject({ status: 400 });
    expect(seen).toHaveLength(1);
  });
});

describe('tool calling: stream()', () => {
  it('assembles tool calls from fragmented SSE deltas by index', async () => {
    handler = (_s, res) => sse(res, [
      { model: 'fake-model', choices: [{ delta: { role: 'assistant', content: 'Checking. ' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_x', type: 'function', function: { name: TOOLS[0].name, arguments: '' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"que' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_y', type: 'function', function: { name: TOOLS[1].name, arguments: '{"title":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"tides"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '"Draft"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } },
    ]);
    const out = await collect(provider().stream({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'auto' }));
    expect(seen[0].body.stream).toBe(true);
    expect(seen[0].body.tools).toHaveLength(2);
    const deltas = out.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text).join('');
    expect(deltas).toBe('Checking. ');
    const done = out[out.length - 1];
    expect(done.type).toBe('done');
    if (done.type !== 'done') return;
    expect(done.result.finishReason).toBe('tool_calls');
    expect(done.result.usage).toEqual({ inputTokens: 9, outputTokens: 4 });
    expect(done.result.toolCalls).toEqual([
      { id: 'call_x', name: TOOLS[0].name, arguments: '{"query":"tides"}' },
      { id: 'call_y', name: TOOLS[1].name, arguments: '{"title":"Draft"}' },
    ]);
  });

  it('keeps a <think> block out of the text but still reads the tool calls', async () => {
    handler = (_s, res) => sse(res, [
      { choices: [{ delta: { content: '<think>hmm' } }] },
      { choices: [{ delta: { content: '</think>' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: TOOLS[0].name, arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
    ]);
    const out = await collect(provider().stream({ messages: msgs, json: false, tools: TOOLS }));
    expect(out.filter((c) => c.type === 'delta')).toEqual([]);
    const done = out.at(-1)!;
    if (done.type !== 'done') throw new Error('no done');
    expect(done.result.text).toBe('');
    expect(done.result.toolCalls).toEqual([{ id: 'c1', name: TOOLS[0].name, arguments: '{}' }]);
  });

  it('plain text streams report finish stop with no tool calls', async () => {
    handler = (_s, res) => sse(res, [{ choices: [{ delta: { content: 'Hello' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
    const out = await collect(provider().stream({ messages: msgs, json: false, tools: TOOLS }));
    const done = out.at(-1)!;
    if (done.type !== 'done') throw new Error('no done');
    expect(done.result).toMatchObject({ text: 'Hello', finishReason: 'stop' });
    expect(done.result.toolCalls).toBeUndefined();
  });

  it('a stream without tools carries no tool fields at all', async () => {
    handler = (_s, res) => sse(res, [{ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] }]);
    const out = await collect(provider().stream({ messages: msgs, json: false }));
    const done = out.at(-1)!;
    if (done.type !== 'done') throw new Error('no done');
    expect(Object.keys(done.result).sort()).toEqual(['model', 'text', 'usage']);
  });

  it('falls back without tools on a 400 about tools and flags toolsUnsupported', async () => {
    handler = (s, res) => {
      if (s.body.tools) json(res, 400, { error: { message: '"tools" is not supported by this server' } });
      else sse(res, [{ choices: [{ delta: { content: 'No tools here.' }, finish_reason: 'stop' }] }]);
    };
    const out = await collect(provider().stream({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'auto' }));
    expect(seen).toHaveLength(2);
    expect(seen[1].body.tools).toBeUndefined();
    const done = out.at(-1)!;
    if (done.type !== 'done') throw new Error('no done');
    expect(done.result).toMatchObject({ text: 'No tools here.', toolsUnsupported: true });
  });

  it('reads tool calls from a server that ignores stream:true', async () => {
    handler = (_s, res) => json(res, 200, {
      choices: [{ message: { content: null, tool_calls: [{ id: 'j1', type: 'function', function: { name: TOOLS[1].name, arguments: '{"title":"A"}' } }] }, finish_reason: 'tool_calls' }],
    });
    const out = await collect(provider().stream({ messages: msgs, json: false, tools: TOOLS }));
    const done = out.at(-1)!;
    if (done.type !== 'done') throw new Error('no done');
    expect(done.result.toolCalls).toEqual([{ id: 'j1', name: TOOLS[1].name, arguments: '{"title":"A"}' }]);
  });
});

describe('ToolCallAssembler', () => {
  it('ignores fragments with no name and fills missing ids', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 2, function: { arguments: '{"a":1}' } }]);
    a.push([{ index: 0, function: { name: 'x', arguments: '{' } }]);
    a.push([{ index: 0, function: { arguments: '}' } }]);
    a.push(null);
    expect(a.result()).toEqual([{ id: 'call_0', name: 'x', arguments: '{}' }]);
  });
});
