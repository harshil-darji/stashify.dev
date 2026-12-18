// OWNER: Slice C. The mock provider's deterministic tool calling: which tool a message names,
// and how it answers once tool results come back (including declined and expired calls).
import { describe, it, expect } from 'vitest';
import { section } from '../../shared/ai';
import { MockProvider, MOCK_TOOL_RE, mockToolTurn } from '../../server/ai/provider/mock';
import type { ChatMsg, StreamChunk, ToolSpec } from '../../server/ai/provider/types';

const mock = new MockProvider({ chunkSize: 5 });
const spec = (name: string): ToolSpec => ({ name, description: name, parameters: { type: 'object' } });
const TOOLS = [spec('fake_notes__search_notes'), spec('fake_notes__create_page'), spec('plain_tool')];

function chatPrompt(message: string, history?: string): ChatMsg[] {
  const body = [section('TASK', 'chat'), section('NOTE', 'Some note.'), ...(history ? [section('CHAT_HISTORY', history)] : []), section('MESSAGE', message)].join('\n\n');
  return [{ role: 'system', content: 'rules' }, { role: 'user', content: body }];
}
async function collect(msgs: ChatMsg[], tools?: ToolSpec[], toolChoice?: 'auto' | 'none') {
  const out: StreamChunk[] = [];
  for await (const c of mock.stream({ messages: msgs, json: false, tools, toolChoice })) out.push(c);
  const done = out.at(-1)!;
  if (done.type !== 'done') throw new Error('no done');
  const text = out.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text).join('');
  return { text, result: done.result };
}

describe('MOCK_TOOL_RE', () => {
  it('reads the tool token and optional JSON arguments', () => {
    const m = [...'please call tool search_notes with {"query":"tides"} and then use the tool create_page'.matchAll(MOCK_TOOL_RE)];
    expect(m.map((x) => [x[1], x[2]])).toEqual([['search_notes', '{"query":"tides"}'], ['create_page', undefined]]);
  });
});

describe('mock tool calls', () => {
  it('advertises tools', () => {
    expect(mock.tools).toBe(true);
  });

  it('calls a tool by its suffix after __ with the JSON arguments as written', async () => {
    const { text, result } = await collect(chatPrompt('call tool search_notes with {"query":"tides"}'), TOOLS);
    expect(text).toBe('');
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls).toEqual([{ id: 'call_0', name: 'fake_notes__search_notes', arguments: '{"query":"tides"}' }]);
  });

  it('calls by exact name, defaults arguments to {}, and makes several calls in order', async () => {
    const r = await mock.complete({ messages: chatPrompt('run tool plain_tool, then use tool create_page with {"title":"Draft"}'), json: false, tools: TOOLS });
    expect(r.toolCalls).toEqual([
      { id: 'call_0', name: 'plain_tool', arguments: '{}' },
      { id: 'call_1', name: 'fake_notes__create_page', arguments: '{"title":"Draft"}' },
    ]);
  });

  it('falls through to the usual answer for unknown tools, no tools, or toolChoice none', async () => {
    const unknown = await collect(chatPrompt('call tool nope'), TOOLS);
    expect(unknown.result.toolCalls).toBeUndefined();
    expect(unknown.result.finishReason).toBe('stop');
    expect(unknown.text).toContain('You asked: "call tool nope"');

    const none = await collect(chatPrompt('call tool search_notes'), undefined);
    expect(none.result.toolCalls).toBeUndefined();
    expect(none.result.finishReason).toBeUndefined();

    const off = await collect(chatPrompt('call tool search_notes'), TOOLS, 'none');
    expect(off.result.toolCalls).toBeUndefined();
  });

  it('only reads the MESSAGE section, not earlier history', async () => {
    const r = await collect(chatPrompt('what next?', 'user: call tool search_notes'), TOOLS);
    expect(r.result.toolCalls).toBeUndefined();
  });
});

describe('mock answer mode', () => {
  const base = chatPrompt('call tool search_notes and call tool create_page');
  const calls = [
    { id: 'call_0', name: 'fake_notes__search_notes', arguments: '{}' },
    { id: 'call_1', name: 'fake_notes__create_page', arguments: '{}' },
  ];

  it('quotes the first line of each result and cites the first source', async () => {
    const msgs: ChatMsg[] = [
      ...base,
      { role: 'assistant', content: '', toolCalls: calls },
      { role: 'tool', toolCallId: 'call_0', content: '\n  Found: Field notes about tides\nmore\n\n[3] Tides (https://example.com/tides)' },
      { role: 'tool', toolCallId: 'call_1', content: 'Created page Draft' },
    ];
    const { text, result } = await collect(msgs, TOOLS);
    expect(text).toBe('From fake_notes__search_notes: "Found: Field notes about tides" From fake_notes__create_page: "Created page Draft" [3]');
    expect(result.finishReason).toBe('stop');
    expect(result.toolCalls).toBeUndefined();
  });

  it('says it left a declined or expired call alone', async () => {
    const msgs: ChatMsg[] = [
      ...base,
      { role: 'assistant', content: '', toolCalls: calls },
      { role: 'tool', toolCallId: 'call_0', content: 'The writer declined this call. Do not retry it.' },
      { role: 'tool', toolCallId: 'call_1', content: 'This request expired before the writer answered.' },
    ];
    const r = await mock.complete({ messages: msgs, json: false, tools: TOOLS, toolChoice: 'none' });
    expect(r.text).toBe('Okay, I left fake_notes__search_notes alone. Okay, I left fake_notes__create_page alone.');
  });

  it('clips a long first line to 120 characters', () => {
    const long = 'x'.repeat(300);
    const turn = mockToolTurn({ messages: [...base, { role: 'assistant', content: '', toolCalls: [calls[0]] }, { role: 'tool', toolCallId: 'call_0', content: long }], tools: TOOLS });
    expect(turn?.text).toBe(`From fake_notes__search_notes: "${'x'.repeat(120)}…"`);
  });
});
