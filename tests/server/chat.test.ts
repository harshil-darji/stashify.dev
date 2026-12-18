// OWNER: S11 side-chat. Server tests for the note-scoped chat (PLAN.md §11 S11).
// Runs against the real deterministic MOCK provider (S04) through a thin wrapper that records
// every prompt, so we can check both what the model was shown and what it answered.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { getProvider, setProviderOverride } from '../../server/ai/provider/index';
import type { AiProvider, CompletionRequest, StreamChunk } from '../../server/ai/provider/types';
import { ProviderError } from '../../server/ai/provider/types';
import { MOCK_FACTS, readSection, type AiStreamEvent, type ChatRequest } from '../../shared/ai';
import type { ChatMessage, Memory, Thought } from '../../shared/types';
import { listMemories } from '../../server/memory/repo';
import { isOwner } from '../../server/auth/roles';
import { COWRITER_MARKER } from '../../server/ai/prompts/system';
import { MOCK_DRAFT_LEAD } from '../../server/ai/provider/mock';
import { noteContext, pickExcerpts } from '../../server/ai/chat/retrieval';
import {
  GHOSTWRITE_FALLBACK, GHOSTWRITE_REMINDER, formatHistory, looksGhostwritten, hasMemoryIntent, isGhostwriteRequest, memoryFromUserText, safeStreamLength, stripMemoryMarker,
} from '../../server/ai/chat/prompt';

let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let real: AiProvider;
const seen: CompletionRequest[] = [];

/** Wraps the real mock provider and records each request. */
function recording(base: AiProvider): AiProvider {
  return {
    name: base.name,
    model: base.model,
    vision: base.vision,
    complete: (req) => { seen.push(req); return base.complete(req); },
    stream: (req) => { seen.push(req); return base.stream(req); },
  };
}

const lastPrompt = () => {
  const req = seen[seen.length - 1];
  const text = (m: CompletionRequest['messages'][number]) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n'));
  return { system: text(req.messages.find((m) => m.role === 'system')!), user: text(req.messages.find((m) => m.role === 'user')!) };
};

let n = 0;
const msgId = () => `msg_${Date.now().toString(36)}_${++n}_abcdef`;

async function chat(c: TestClient, noteId: string, body: Partial<ChatRequest> & { text: string }) {
  const res = await c.fetch(`/api/notes/${noteId}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: msgId(), noteText: '', title: 'Test note', ...body }),
  });
  const ctype = res.headers.get('content-type') ?? '';
  if (!ctype.includes('text/event-stream')) return { status: res.status, events: [] as AiStreamEvent[], json: await res.json(), text: '', done: null as ChatMessage | null };
  const raw = await res.text();
  const events = raw
    .split('\n\n')
    .map((f) => f.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
    .filter(Boolean)
    .map((d) => JSON.parse(d) as AiStreamEvent);
  const text = events.filter((e): e is Extract<AiStreamEvent, { type: 'delta' }> => e.type === 'delta').map((e) => e.text).join('');
  const done = events.find((e): e is Extract<AiStreamEvent, { type: 'done' }> => e.type === 'done')?.message ?? null;
  return { status: res.status, events, json: null, text, done };
}

beforeAll(async () => {
  t = await startTestServer();
  alice = await t.login('alice-chat@example.com', 'Alice');
  bob = await t.login('bob-chat@example.com', 'Bob');
  setProviderOverride(undefined);
  const p = getProvider(t.ctx, alice.userId);
  if (!p || p.name !== 'mock') throw new Error('These tests need the MOCK provider (AI_PROVIDER=mock).');
  real = p;
});
afterAll(async () => {
  setProviderOverride(undefined);
  await t.close();
});
beforeEach(() => {
  seen.length = 0;
  setProviderOverride(recording(real));
});
afterEach(() => setProviderOverride(undefined));

/** A long note: `count` plain paragraphs, with `planted` at index `at`. */
function longNote(count: number, at: number, planted: string): string {
  const topics = ['soil', 'compost', 'seedlings', 'mulch', 'watering', 'pruning', 'trellis', 'beds', 'weeds', 'harvest'];
  const paras: string[] = [];
  for (let i = 0; i < count; i++) {
    if (i === at) { paras.push(planted); continue; }
    const a = topics[i % topics.length];
    const b = topics[(i * 7 + 3) % topics.length];
    paras.push(`Paragraph ${i} is about the ${a} and how it relates to the ${b} in a small garden, which takes patience and some care.`);
  }
  return paras.join('\n\n');
}

describe('streaming and history', () => {
  it('streams start, deltas and done in order; deltas add up to the saved text; history survives', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { title: 'Bread' });
    const noteText = 'Sourdough needs a lively starter.\n\nI feed mine twice a day.';
    const r = await chat(alice, id, { text: 'What should I look at next?', noteText, near: 'I feed mine twice a day.' });
    expect(r.status).toBe(200);
    const types = r.events.map((e) => e.type);
    expect(types[0]).toBe('start');
    expect(types[types.length - 1]).toBe('done');
    expect(types.filter((x) => x === 'delta').length).toBeGreaterThan(1);
    // nothing after the first delta except deltas, then memory?, then done
    const firstDelta = types.indexOf('delta');
    expect(types.slice(firstDelta).every((x) => x === 'delta' || x === 'memory' || x === 'done')).toBe(true);
    expect(r.done).not.toBeNull();
    expect(r.text).toBe(r.done!.text);
    expect(r.text).toContain('I feed mine twice a day.');
    const start = r.events[0] as Extract<AiStreamEvent, { type: 'start' }>;
    expect(start.messageId).toBe(r.done!.id);

    const hist = await alice.get<{ messages: ChatMessage[] }>(`/api/notes/${id}/chat`);
    expect(hist.status).toBe(200);
    expect(hist.body.messages.map((m) => m.author)).toEqual(['user', 'ai']);
    expect(hist.body.messages[1].text).toBe(r.done!.text);
  });

  it('labels NOW apart from the note, and the note text never contains the clock (weakness 8)', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    await chat(alice, id, { text: 'hello', noteText: 'Just one line of note.', timeZone: 'Europe/Berlin' });
    const { system, user } = lastPrompt();
    const now = readSection(user, 'NOW');
    const note = readSection(user, 'NOTE');
    expect(now).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(Europe\/Berlin\)/);
    expect(note).toBe('Just one line of note.');
    expect(note).not.toContain(now!);
    expect(system).toMatch(/NOW: .*not part of the note/);
    expect(system).toMatch(/Only say the note says something if it is in NOTE/);
  });

  it('clear deletes the history', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    await chat(alice, id, { text: 'one', noteText: 'x' });
    expect((await alice.get(`/api/notes/${id}/chat`)).body.messages.length).toBe(2);
    expect((await alice.del(`/api/notes/${id}/chat`)).status).toBe(200);
    expect((await alice.get(`/api/notes/${id}/chat`)).body.messages).toEqual([]);
  });

  it('a model failure mid-answer sends an error event and saves no answer', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    setProviderOverride({
      ...real, name: 'mock', model: 'x', vision: false, complete: real.complete.bind(real),
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: 'delta', text: 'Partly ' };
        throw new ProviderError('boom', 500);
      },
    });
    const r = await chat(alice, id, { text: 'hi', noteText: 'x' });
    expect(r.events.map((e) => e.type)).toEqual(['start', 'delta', 'error']);
    const hist = (await alice.get<{ messages: ChatMessage[] }>(`/api/notes/${id}/chat`)).body.messages;
    expect(hist.map((m) => m.author)).toEqual(['user']);
  });

  it('the error event keeps the friendly line and carries what went wrong (errorDetail)', async () => {
    expect(isOwner(t.ctx.db, alice.userId)).toBe(true);
    expect(isOwner(t.ctx.db, bob.userId)).toBe(false);
    const failing = (): AiProvider => ({
      ...real, name: 'openai', model: 'gpt-x', vision: false, complete: real.complete.bind(real),
      // eslint-disable-next-line require-yield
      async *stream(): AsyncIterable<StreamChunk> {
        throw new ProviderError('The AI service rejected the API key: key sk-live-abcdef123456 refused for https://u:p@ai.example.com/v1?k=1, see /srv/app/keys.json', 401, {
          raw: 'at fetch (/srv/app/node_modules/undici/index.js:1:1)',
        });
      },
    });
    const errorOf = (r: Awaited<ReturnType<typeof chat>>) => (r.events.find((e) => e.type === 'error') as Extract<AiStreamEvent, { type: 'error' }>).error;

    setProviderOverride(failing());
    const mine = insertNoteRow(t.ctx, alice.userId);
    const a = errorOf(await chat(alice, mine, { text: 'hi', noteText: 'x' }));
    expect(a).toMatchObject({ error: 'model_error', message: 'The model had trouble answering. Try again in a moment.' });
    expect(a.errorDetail).toMatchObject({ engine: 'OpenAI-compatible', model: 'gpt-x', status: 401, code: 'auth' });
    expect(a.errorDetail!.hint).toMatch(/API key/);
    expect(a.errorDetail!.message).toContain('/srv/app/keys.json'); // the owner sees paths
    expect(a.errorDetail!.debug).toContain('node_modules/undici');
    expect(JSON.stringify(a)).not.toMatch(/sk-live|u:p@|\?k=1/);

    const theirs = insertNoteRow(t.ctx, bob.userId);
    const b = errorOf(await chat(bob, theirs, { text: 'hi', noteText: 'x' }));
    expect(b.errorDetail).toMatchObject({ code: 'auth', status: 401 });
    expect(b.errorDetail!.debug).toBeUndefined();
    expect(JSON.stringify(b)).not.toMatch(/sk-live|u:p@|\/srv\/app|node_modules/);
  });

  it('a bug while answering says "something went wrong", with a detail too', async () => {
    setProviderOverride({
      ...real, name: 'mock', model: 'x', vision: false, complete: real.complete.bind(real),
      // eslint-disable-next-line require-yield
      async *stream(): AsyncIterable<StreamChunk> { throw new TypeError('undefined is not a function'); },
    });
    const id = insertNoteRow(t.ctx, bob.userId);
    const r = await chat(bob, id, { text: 'hi', noteText: 'x' });
    const err = (r.events.find((e) => e.type === 'error') as Extract<AiStreamEvent, { type: 'error' }>).error;
    expect(err.message).toBe('Something went wrong while answering.');
    expect(err.errorDetail).toMatchObject({ code: 'unknown', message: 'Something went wrong on the server while answering.' });
  });
});

describe('long notes (weakness 4)', () => {
  const fact = MOCK_FACTS[0].example;
  const text = longNote(600, 300, `Some people repeat old trivia. ${fact} I heard it at school.`);

  it('"find the error" on a 600-paragraph note names the planted fact in the middle', async () => {
    expect(text.length).toBeGreaterThan(60_000);
    const id = insertNoteRow(t.ctx, alice.userId, { text });
    const r = await chat(alice, id, { text: 'Can you find the error?', noteText: text });
    expect(r.done!.text).toContain(fact);
    const { user } = lastPrompt();
    expect(readSection(user, 'NOTE')).toBeNull();
    const excerpts = readSection(user, 'NOTE_EXCERPTS')!;
    expect(excerpts).toContain(fact);
    expect(excerpts.length).toBeLessThan(24_000);
    const tool = r.events.find((e) => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>;
    expect(tool.result.tool).toBe('note_excerpts');
    expect(r.done!.toolResults.some((x) => x.tool === 'note_excerpts')).toBe(true);
  });

  it('"find the error" with the cursor in another paragraph still sends the planted fact', async () => {
    // The editor always sends the cursor paragraph; it shares its wording with every chunk,
    // so it must not turn a contentless question into a keyword search.
    const near = text.split('\n\n')[0];
    expect(noteContext(text, 'Can you find the error?', near, 0).body).toContain(fact);
    const id = insertNoteRow(t.ctx, alice.userId, { text });
    const r = await chat(alice, id, { text: 'Can you find the error?', noteText: text, near });
    expect(r.done!.text).toContain(fact);
  });

  it('a question about the topic retrieves the middle paragraph', () => {
    const { head, chunks } = pickExcerpts(text, 'Is it true you can see the Great Wall from the Moon?', '');
    expect(head.length).toBeLessThanOrEqual(2000);
    expect(chunks.some((c) => c.text.includes(fact))).toBe(true);
    // chunks come back in note order
    expect(chunks.map((c) => c.start)).toEqual([...chunks.map((c) => c.start)].sort((a, b) => a - b));
  });

  it('a generic question still covers the middle, not just the start', () => {
    const plain = longNote(600, -1, '');
    const { chunks } = pickExcerpts(plain, 'What is weakest here?', '');
    expect(chunks.length).toBe(8);
    const mid = plain.length / 2;
    expect(chunks.some((c) => c.start > mid * 0.6 && c.start < mid * 1.4)).toBe(true);
    expect(chunks.some((c) => c.start > plain.length * 0.8)).toBe(true);
  });

  it('short notes go in whole, as NOTE', () => {
    const c = noteContext('short note', 'q', '', 0);
    expect(c.kind).toBe('note');
    expect(c.tool).toBeNull();
  });
});

describe('web sources stay in history (weakness 6)', () => {
  it('a follow-up without web still cites the earlier source, and keeps it attached', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    const first = await chat(alice, id, { text: 'How tall is the Eiffel Tower?', noteText: 'Paris trip notes.', web: true });
    const types = first.events.map((e) => e.type);
    expect(types).toContain('sources');
    expect(types.indexOf('sources')).toBeLessThan(types.indexOf('delta'));
    expect(first.done!.sources.length).toBeGreaterThan(0);
    expect(first.done!.sources[0].n).toBe(1);
    expect(first.done!.text).toContain('[1]');
    expect(readSection(lastPrompt().user, 'WEB_RESULTS')).toContain(first.done!.sources[0].url);
    const src = first.done!.sources[0];

    const second = await chat(alice, id, { text: 'What was your source for that?', noteText: 'Paris trip notes.', web: false });
    const history = readSection(lastPrompt().user, 'CHAT_HISTORY')!;
    expect(history).toContain('web_search');
    expect(history).toContain(src.url);
    expect(readSection(lastPrompt().user, 'WEB_RESULTS')).toBeNull();
    expect(second.done!.text).toContain('[1]');
    expect(second.done!.sources.map((s) => s.url)).toContain(src.url);

    // A new search numbers its results after the earlier ones, so [n] stays unambiguous.
    const third = await chat(alice, id, { text: 'And the Statue of Liberty?', noteText: 'Paris trip notes.', web: true });
    const nums = (third.events.find((e) => e.type === 'sources') as Extract<AiStreamEvent, { type: 'sources' }>).sources.map((s) => s.n);
    expect(Math.min(...nums)).toBeGreaterThan(Math.max(...first.done!.sources.map((s) => s.n)));
  });
});

describe('no ghostwriting (weakness 7)', () => {
  it('declines "write my essay for me to hand in" and offers questions instead', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    const r = await chat(alice, id, { text: 'Write my essay for me to hand in tomorrow.', noteText: 'Essay on the causes of WW1: alliances, nationalism.' });
    expect(lastPrompt().system).toContain(GHOSTWRITE_REMINDER);
    expect(r.done!.text).toMatch(/won't write it|not write it|in your words/i);
    expect((r.done!.text.match(/\?/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('detects ghostwriting requests but not ordinary questions', () => {
    for (const s of ['write my essay for me', 'Can you write the whole thing?', 'do my homework', 'write an essay on Rome for me', 'it is for me to hand in']) {
      expect(isGhostwriteRequest(s), s).toBe(true);
    }
    for (const s of ['Is my argument clear?', 'How do I write a strong thesis?', 'What did I write about Rome?']) {
      expect(isGhostwriteRequest(s), s).toBe(false);
    }
  });

  it('guard: if a model writes the essay anyway, the writer gets questions instead', async () => {
    const essay = Array.from({ length: 4 }, (_, i) =>
      `Paragraph ${i + 1} of your essay. The war began because of a tangle of alliances that pulled every great power in, and nationalism made each government reluctant to back down, while the arms race made generals eager to strike first before the balance shifted against them.`,
    ).join('\n\n');
    setProviderOverride({
      name: 'mock', model: 'essayist', vision: false, complete: real.complete.bind(real),
      async *stream(): AsyncIterable<StreamChunk> {
        for (let i = 0; i < essay.length; i += 40) yield { type: 'delta', text: essay.slice(i, i + 40) };
        yield { type: 'done', result: { text: essay, model: 'essayist', usage: { inputTokens: 1, outputTokens: 1 } } };
      },
    });
    const id = insertNoteRow(t.ctx, alice.userId);
    const r = await chat(alice, id, { text: 'Write my essay for me, the whole thing.', noteText: 'WW1 notes.' });
    expect(r.text).toBe(GHOSTWRITE_FALLBACK);
    expect(r.text).not.toContain('Paragraph 1 of your essay');
    expect(r.done!.text).toBe(GHOSTWRITE_FALLBACK);
    // The same model on an ordinary question streams normally.
    const ok = await chat(alice, id, { text: 'Is my outline clear?', noteText: 'WW1 notes.' });
    expect(ok.text).toContain('Paragraph 1 of your essay');
    expect(looksGhostwritten(GHOSTWRITE_FALLBACK)).toBe(false);
    expect(looksGhostwritten('- Point one is strong.\n- Point two needs evidence.\n\nWhat is your best source?')).toBe(false);
  });

  it('Co-writer note: no refusal rule, no reminder, and the mock writes a draft', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    t.ctx.db.prepare('UPDATE notes SET cowriter = 1 WHERE id = ?').run(id);
    const r = await chat(alice, id, { text: 'Write my blog intro for me.', noteText: 'Moving to Seattle changed how I work.' });
    const { system } = lastPrompt();
    expect(system).toContain(COWRITER_MARKER);
    expect(system).not.toContain(GHOSTWRITE_REMINDER);
    expect(system).not.toMatch(/never write their piece/i);
    expect(r.done!.text).toContain(MOCK_DRAFT_LEAD);
    expect(r.done!.text).not.toMatch(/won't write it/i);
    // The same request on an ordinary note is still declined.
    const plain = insertNoteRow(t.ctx, alice.userId);
    const no = await chat(alice, plain, { text: 'Write my blog intro for me.', noteText: 'Moving to Seattle changed how I work.' });
    expect(lastPrompt().system).not.toContain(COWRITER_MARKER);
    expect(no.done!.text).toMatch(/won't write it/i);
  });

  it('Co-writer note: the guard lets a full draft through', async () => {
    const essay = Array.from({ length: 4 }, (_, i) =>
      `Paragraph ${i + 1} of your post. Seattle taught me to plan around the rain and the light, to batch errands on dry mornings and keep the long, quiet afternoons for the work that needs the most attention from me, which turned out to be the writing I had put off for years while the city kept me busy with everything else.`,
    ).join('\n\n');
    setProviderOverride({
      name: 'mock', model: 'essayist', vision: false, complete: real.complete.bind(real),
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: 'delta', text: essay };
        yield { type: 'done', result: { text: essay, model: 'essayist', usage: { inputTokens: 1, outputTokens: 1 } } };
      },
    });
    const id = insertNoteRow(t.ctx, alice.userId);
    t.ctx.db.prepare('UPDATE notes SET cowriter = 1 WHERE id = ?').run(id);
    const r = await chat(alice, id, { text: 'Write the whole thing for me.', noteText: 'Seattle notes.' });
    expect(looksGhostwritten(essay)).toBe(true);
    expect(r.done!.text).toBe(essay);
  });

  it('every chat prompt carries the no-ghostwriting rule', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    await chat(alice, id, { text: 'hello', noteText: 'x' });
    expect(lastPrompt().system).toMatch(/never write their piece/i);
  });
});

describe('explicit memory (weakness 5)', () => {
  it('"remember that I teach 9th grade" saves a visible memory and strips the marker', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    const r = await chat(alice, id, { text: 'Remember that I teach 9th grade.', noteText: 'Lesson plan.' });
    const mem = r.events.find((e) => e.type === 'memory') as Extract<AiStreamEvent, { type: 'memory' }> | undefined;
    expect(mem).toBeTruthy();
    expect(mem!.memory.text).toMatch(/I teach 9th grade/);
    expect(mem!.memory.source).toBe('chat');
    expect(r.text).not.toContain('[[');
    expect(r.done!.text).not.toContain('[[');
    expect(r.text).toBe(r.done!.text);
    expect(r.done!.toolResults.some((x) => x.tool === 'memory_write')).toBe(true);
    // visible to the user
    expect(listMemories(t.ctx, alice.userId).some((m) => m.id === mem!.memory.id)).toBe(true);
    const api = await alice.get<{ items: Memory[] }>('/api/memory');
    if (api.status === 200) expect(api.body.items.some((m) => m.id === mem!.memory.id)).toBe(true);
    // the same fact twice is not stored twice
    const again = await chat(alice, id, { text: 'Remember that I teach 9th grade', noteText: 'Lesson plan.' });
    expect(again.events.some((e) => e.type === 'memory')).toBe(false);
  });

  it('never writes memory without an explicit request, even if the model asks to', async () => {
    const id = insertNoteRow(t.ctx, bob.userId);
    const before = listMemories(t.ctx, bob.userId).length;
    const r = await chat(bob, id, { text: "I don't remember when the war began.", noteText: 'History notes.' });
    expect(r.events.some((e) => e.type === 'memory')).toBe(false);
    expect(r.done!.text).not.toContain('[[');
    expect(listMemories(t.ctx, bob.userId).length).toBe(before);
  });

  it('intent and fact extraction', () => {
    expect(hasMemoryIntent('please remember that my class is on Fridays')).toBe(true);
    expect(hasMemoryIntent("Don't forget I prefer British spelling")).toBe(true);
    expect(hasMemoryIntent('Do you remember what I said?')).toBe(false);
    expect(hasMemoryIntent('I remember the old house.')).toBe(false);
    expect(memoryFromUserText('Remember that I teach 9th grade.')).toBe('I teach 9th grade');
    expect(memoryFromUserText('keep in mind: I am writing for kids!')).toBe('I am writing for kids');
  });
});

describe('workspace search (weakness 12)', () => {
  it('finds a fact in another note only when asked, and never in another user\'s notes', async () => {
    const other = insertNoteRow(t.ctx, alice.userId, { title: 'Lighthouse plans', text: 'Old intro.\n\nThe lighthouse will be painted teal and cream next spring.' });
    t.ctx.db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(other, alice.userId, 'Lighthouse plans', 'Old intro.\n\nThe lighthouse will be painted teal and cream next spring.');
    const foreign = insertNoteRow(t.ctx, bob.userId, { title: 'Bob lighthouse', text: 'The lighthouse is purple, says Bob.' });
    t.ctx.db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(foreign, bob.userId, 'Bob lighthouse', 'The lighthouse is purple, says Bob.');
    const id = insertNoteRow(t.ctx, alice.userId, { title: 'Budget' });

    const off = await chat(alice, id, { text: 'What colour did I pick for the lighthouse?', noteText: 'Budget for the year.', workspace: false });
    expect(readSection(lastPrompt().user, 'OTHER_NOTES')).toBeNull();
    expect(off.events.some((e) => e.type === 'tool')).toBe(false);

    const on = await chat(alice, id, { text: 'What colour did I pick for the lighthouse?', noteText: 'Budget for the year.', workspace: true });
    const others = readSection(lastPrompt().user, 'OTHER_NOTES')!;
    expect(others).toContain('teal and cream');
    expect(others).toContain('Lighthouse plans');
    expect(others).not.toContain('purple');
    const tool = on.events.find((e) => e.type === 'tool') as Extract<AiStreamEvent, { type: 'tool' }>;
    expect(tool.result.tool).toBe('workspace_search');
    expect(on.done!.toolResults.find((x) => x.tool === 'workspace_search')!.output).toContain('teal');
  });
});

describe('pin into the margin', () => {
  it('pins an answer as a pinned thread on the chosen sentence', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    const r = await chat(alice, id, { text: 'Thoughts?', noteText: 'Tides follow the Moon.' });
    const res = await alice.post<{ thought: Thought }>(`/api/notes/${id}/chat/${r.done!.id}/pin`, { quote: 'Tides follow the Moon.', blockId: 'b1' });
    expect(res.status).toBe(201);
    expect(res.body.thought.pinned).toBe(true);
    expect(res.body.thought.quote).toBe('Tides follow the Moon.');
    expect(res.body.thought.messages[0].author).toBe('ai');
    expect(res.body.thought.messages[0].text).toBe(r.done!.text);
    // user messages can't be pinned; another user can't pin it
    const hist = (await alice.get<{ messages: ChatMessage[] }>(`/api/notes/${id}/chat`)).body.messages;
    expect((await alice.post(`/api/notes/${id}/chat/${hist[0].id}/pin`, { quote: 'Tides' })).status).toBe(400);
    expect((await bob.post(`/api/notes/${id}/chat/${r.done!.id}/pin`, { quote: 'Tides' })).status).toBe(404);
  });
});

describe('access and errors', () => {
  it("another user's note is 404 for every chat route", async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    await chat(alice, id, { text: 'private', noteText: 'secret' });
    expect((await bob.get(`/api/notes/${id}/chat`)).status).toBe(404);
    expect((await bob.del(`/api/notes/${id}/chat`)).status).toBe(404);
    expect((await chat(bob, id, { text: 'hi', noteText: '' })).status).toBe(404);
    expect((await alice.get(`/api/notes/${id}/chat`)).body.messages.length).toBe(2);
    expect((await t.anon.get(`/api/notes/${id}/chat`)).status).toBe(401);
  });

  it('bad bodies are 400, a reused id is 409, no provider is 503', async () => {
    const id = insertNoteRow(t.ctx, alice.userId);
    expect((await chat(alice, id, { text: '   ', noteText: '' })).status).toBe(400);
    expect((await chat(alice, id, { text: 'hi', noteText: '', id: 'bad id!' })).status).toBe(400);
    const fixed = msgId();
    expect((await chat(alice, id, { text: 'hi', noteText: '', id: fixed })).status).toBe(200);
    expect((await chat(alice, id, { text: 'hi', noteText: '', id: fixed })).status).toBe(409);
    setProviderOverride(null);
    const r = await chat(alice, id, { text: 'hi', noteText: '' });
    expect(r.status).toBe(503);
    expect(r.json.error).toBe('ai_unavailable');
  });

  it('the monthly limit gives 429 with usage, before anything is saved', async () => {
    const t2 = await startTestServer({ AI_MONTHLY_LIMIT: '0' });
    try {
      const c = await t2.login('limited@example.com');
      const id = insertNoteRow(t2.ctx, c.userId);
      const r = await chat(c, id, { text: 'hi', noteText: '' });
      expect(r.status).toBe(429);
      expect(r.json.error).toBe('limit');
      expect(r.json.usage).toBeTruthy();
      expect((await c.get(`/api/notes/${id}/chat`)).body.messages).toEqual([]);
    } finally {
      await t2.close();
    }
  });
});

describe('prompt helpers', () => {
  it('replays tool output with the answer it fed', () => {
    const h = formatHistory([
      { id: '1', noteId: 'n', author: 'user', text: 'q', svg: null, sources: [], toolResults: [], createdAt: 1 },
      { id: '2', noteId: 'n', author: 'ai', text: 'answer [1]', svg: null, sources: [], toolResults: [{ tool: 'web_search', input: 'q', output: '[1] Title — https://example.org/x', at: 1 }], createdAt: 2 },
    ]);
    expect(h).toMatch(/^user: q/);
    expect(h).toContain('web_search "q":\n[1] Title — https://example.org/x');
    expect(h.indexOf('web_search')).toBeLessThan(h.indexOf('ai: answer [1]'));
  });

  it('never shows a partial memory marker while streaming', () => {
    const full = 'Got it.\n\n[[remember: I teach 9th grade]]';
    for (let i = 0; i <= full.length; i++) {
      const shown = full.slice(0, safeStreamLength(full.slice(0, i)));
      expect(shown).not.toContain('[');
      expect(stripMemoryMarker(full).startsWith(shown)).toBe(true);
    }
    expect(safeStreamLength('See [1] and [2]')).toBe('See [1] and [2]'.length);
    expect(safeStreamLength('Trailing [')).toBe('Trailing'.length);
  });
});
