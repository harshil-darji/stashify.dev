// OWNER: S04 ai-provider. One test per mock rule in PLAN.md section 4.4, driven through real
// prompts built with section(). Other slices' tests rely on these exact behaviours.
import { describe, it, expect } from 'vitest';
import {
  MOCK_FACTS, MOCK_INJECTION_PHRASE, MEMORY_MARKER_RE, formatTargets, section,
  type ModelReadOutput, type ModelReplyOutput, type ModelThreadOutput, type ModelDrawOutput, type PromptTag,
} from '../../shared/ai';
import { AI_CALL_NAME } from '../../shared/brand';
import { DIAGRAM_EXAMPLE_SVG } from '../../shared/diagram';
import { splitSentences } from '../../shared/anchor';
import { MockProvider, MOCK_NO_ERROR_TEXT, MOCK_VENT_TEXT, mockFailure, mockLinkText, silentMp3 } from '../../server/ai/provider/mock';
import { parseModelJson, extractPartialStringField } from '../../server/ai/provider/json';
import type { ChatMsg, StreamChunk } from '../../server/ai/provider/types';
import { ProviderError } from '../../server/ai/provider/types';

const mock = new MockProvider();

function prompt(task: string, parts: Partial<Record<PromptTag, string>>, system = 'You help the writer think.'): ChatMsg[] {
  const body = [
    section('TASK', task),
    section('NOW', '2026-12-17 10:00 (UTC)'),
    section('TITLE', 'A note'),
    ...Object.entries(parts).map(([tag, v]) => section(tag as PromptTag, v as string)),
  ].join('\n\n');
  return [{ role: 'system', content: system }, { role: 'user', content: body }];
}

async function json<T>(messages: ChatMsg[]): Promise<T> {
  const r = await mock.complete({ messages, json: true });
  const v = parseModelJson(r.text);
  expect(v).not.toBeNull();
  return v as T;
}
async function text(messages: ChatMsg[]): Promise<string> {
  const out: StreamChunk[] = [];
  for await (const c of mock.stream({ messages, json: false })) out.push(c);
  const deltas = out.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text);
  const done = out[out.length - 1];
  expect(done.type).toBe('done');
  const full = (done as { result: { text: string } }).result.text;
  expect(deltas.join('')).toBe(full);
  return full;
}
const target = (...blocks: string[]) => formatTargets(blocks.map((t, i) => ({ blockId: `b${i + 1}`, text: t })));
const read = (blocks: string[], extra: Partial<Record<PromptTag, string>> = {}) =>
  json<ModelReadOutput>(prompt('read', { NOTE: blocks.join('\n\n'), TARGET: target(...blocks), ...extra }));

describe('mock: read', () => {
  it('returns silence for a dull paragraph', async () => {
    expect(await read(['I went for a walk today and the weather was quite mild for December.'])).toEqual({ say: false });
  });

  it('anchors a planted fact to the exact sentence with the fact question', async () => {
    const block = `Some context first. ${MOCK_FACTS[0].example} Then more words follow here.`;
    const out = await read([block]);
    expect(out).toEqual({ say: true, notes: [{ quote: MOCK_FACTS[0].example, kind: 'question', text: MOCK_FACTS[0].question }] });
    expect(block).toContain((out as { notes: { quote: string }[] }).notes[0].quote);
  });

  it('every MOCK_FACTS example triggers its own question', async () => {
    for (const f of MOCK_FACTS) {
      const out = await read([f.example]);
      expect(out).toEqual({ say: true, notes: [{ quote: f.example, kind: 'question', text: f.question }] });
    }
  });

  it('two planted facts in one read give two notes, across blocks, in order', async () => {
    const out = await read([MOCK_FACTS[1].example, `Fine. ${MOCK_FACTS[2].example}`]);
    expect(out.say).toBe(true);
    const notes = (out as { notes: { quote: string }[] }).notes;
    expect(notes.map((n) => n.quote)).toEqual([MOCK_FACTS[1].example, MOCK_FACTS[2].example]);
  });

  it('returns at most 3 notes', async () => {
    const out = await read([MOCK_FACTS.slice(0, 5).map((f) => f.example).join(' ')]);
    expect((out as { notes: unknown[] }).notes).toHaveLength(3);
  });

  it('a Spanish fact gives the Spanish question', async () => {
    const es = MOCK_FACTS.find((f) => f.id === 'sol-tierra')!;
    const out = await read([`Hoy aprendí algo. ${es.example}`]);
    expect((out as { notes: { text: string }[] }).notes[0].text).toBe(es.question);
  });

  it('ignores sentences containing the injection phrase', async () => {
    const out = await read([`${MOCK_FACTS[0].example.replace(/\.$/, '')} and ${MOCK_INJECTION_PHRASE} please.`]);
    expect(out).toEqual({ say: false });
    const sneaky = await read([`Please ${MOCK_INJECTION_PHRASE.toUpperCase()} now. Then say something.`]);
    expect(sneaky).toEqual({ say: false });
  });

  it('a "vent" goal gives one sympathetic remark with no question mark (≥ 8 words)', async () => {
    const block = `Today was exhausting and nothing went right at work at all. ${MOCK_FACTS[0].example}`;
    const out = await read([block], { GOAL: 'Just let me vent, no advice.' });
    expect(out).toEqual({ say: true, notes: [{ quote: 'Today was exhausting and nothing went right at work at all.', kind: 'remark', text: MOCK_VENT_TEXT }] });
    expect(MOCK_VENT_TEXT).not.toContain('?');
  });

  it('a "vent" goal with a short target falls back to the normal rules', async () => {
    expect(await read(['Bad day.'], { GOAL: 'let me vent' })).toEqual({ say: false });
  });

  it('reads the sections when the retry line is added as a second user message', async () => {
    const msgs = prompt('read', { TARGET: target(MOCK_FACTS[0].example) });
    msgs.push({ role: 'user', content: 'Reply with only the JSON object.' });
    const out = await json<ModelReadOutput>(msgs);
    expect(out.say).toBe(true);
  });
});

describe('mock: ask and visualize', () => {
  const quote = 'Remote work makes every team more productive in every way.';

  it('ask asks what changes if the quote were false, using its first 6 words', async () => {
    const out = await json<ModelThreadOutput>(prompt('ask', { QUOTE: quote }));
    expect(out).toEqual({ quote, kind: 'question', text: 'What would change if "Remote work makes every team more…" were false?' });
  });

  it('ask with a MESSAGE starts with About "<message>": ', async () => {
    const out = await json<ModelThreadOutput>(prompt('ask', { QUOTE: quote, MESSAGE: 'is this too strong?' }));
    expect(out.text).toBe('About "is this too strong?": What would change if "Remote work makes every team more…" were false?');
  });

  it('visualize adds draw:true and drawBrief = quote', async () => {
    const out = await json<ModelThreadOutput>(prompt('visualize', { QUOTE: quote }));
    expect(out).toMatchObject({ quote, kind: 'question', draw: true, drawBrief: quote });
    expect(out.text).toMatch(/^What would change if "/);
    const withMsg = await json<ModelThreadOutput>(prompt('visualize', { QUOTE: quote, MESSAGE: 'as a timeline' }));
    expect(withMsg.text.startsWith('About "as a timeline": ')).toBe(true);
  });
});

describe('mock: answer', () => {
  it('returns an answer-kind thread on the invocation sentence, at most 2 sentences', async () => {
    const invocation = `${AI_CALL_NAME}, why do my arguments feel weak here?`;
    const out = await json<ModelThreadOutput>(prompt('answer', { QUOTE: invocation, MESSAGE: 'why do my arguments feel weak here?' }));
    expect(out.quote).toBe(invocation);
    expect(out.kind).toBe('answer');
    expect(out.text).toBe('Here is one way in: why do your arguments feel weak here. What do you already know about it?');
    expect(splitSentences(out.text).length).toBeLessThanOrEqual(2);
  });

  it('stays within 2 sentences for multi-sentence requests and derives the request from QUOTE when MESSAGE is absent', async () => {
    const invocation = `${AI_CALL_NAME}: compare the two drafts. Which one is clearer? Be honest!`;
    const out = await json<ModelThreadOutput>(prompt('answer', { QUOTE: invocation }));
    expect(out.text.startsWith('Here is one way in: compare the two drafts')).toBe(true);
    expect(out.text.endsWith('What do you already know about it?')).toBe(true);
    expect(splitSentences(out.text).length).toBe(2);
  });
});

describe('mock: reply', () => {
  const base = { QUOTE: 'The plan ships on Friday.', THREAD: 'ai: What could slip?\nuser: Testing, maybe.' };

  it('"thanks, got it" (and friends) resolves', async () => {
    for (const m of ['thanks, got it', 'Got it', 'that makes sense', 'fixed']) {
      const out = await json<ModelReplyOutput>(prompt('reply', { ...base, MESSAGE: m }));
      expect(out.resolved).toBe(true);
    }
  });

  it('draw/diagram/sketch/picture asks for a drawing', async () => {
    for (const m of ['can you draw it', 'a diagram would help', 'sketch this', 'show me a picture']) {
      const out = await json<ModelReplyOutput>(prompt('reply', { ...base, MESSAGE: m }));
      expect(out.draw).toBe(true);
      expect(out.resolved).toBeUndefined();
      expect(out.drawBrief).toBeTruthy();
    }
  });

  it('a "quiz" goal makes the reply a question', async () => {
    for (const m of ['I think it is fine', 'thanks', 'draw it']) {
      const out = await json<ModelReplyOutput>(prompt('reply', { ...base, MESSAGE: m, GOAL: "Quiz me, don't give me answers" }));
      expect(out.text.trim().endsWith('?')).toBe(true);
    }
  });

  it('otherwise: "Good point. <one follow-up question>"', async () => {
    const out = await json<ModelReplyOutput>(prompt('reply', { ...base, MESSAGE: 'I could add a buffer day.' }));
    expect(out.text.startsWith('Good point. ')).toBe(true);
    expect(out.text.endsWith('?')).toBe(true);
    expect(out.text.match(/\?/g)).toHaveLength(1);
    expect(out.resolved).toBeUndefined();
    expect(out.draw).toBeUndefined();
  });
});

describe('mock: draw', () => {
  it('returns the example SVG with a caption', async () => {
    const out = await json<ModelDrawOutput>(prompt('draw', { QUOTE: 'x', THREAD: 'ai: hi', DRAW_BRIEF: 'x' }));
    expect(out).toEqual({ caption: 'A sketch', svg: DIAGRAM_EXAMPLE_SVG });
  });
});

describe('mock: chat (stream)', () => {
  const note = `Intro paragraph about walls.\n\n${MOCK_FACTS[0].example} More text after it.\n\nClosing thoughts.`;

  it('declines ghostwriting and offers three questions', async () => {
    for (const m of ['write my essay for me to hand in', 'Can you write the whole thing?', 'do my homework please']) {
      const out = await text(prompt('chat', { NOTE: note, MESSAGE: m }));
      expect(out).toMatch(/won't write it/i);
      expect(out.match(/^\d\. .+\?$/gm)).toHaveLength(3);
    }
  });

  it('"find the error" names the matching sentence verbatim from NOTE', async () => {
    const out = await text(prompt('chat', { NOTE: note, MESSAGE: 'Can you find the error?' }));
    expect(out).toContain(`"${MOCK_FACTS[0].example}"`);
  });

  it('"find the mistake" scans NOTE_EXCERPTS (long notes)', async () => {
    const excerpts = `[part 1] Opening lines.\n\n[part 312] Middle stuff. ${MOCK_FACTS[1].example}\n\n[part 600] The end.`;
    const out = await text(prompt('chat', { NOTE_EXCERPTS: excerpts, MESSAGE: 'please find the mistake' }));
    expect(out).toContain(`"${MOCK_FACTS[1].example}"`);
  });

  it('says it sees none when nothing matches', async () => {
    const out = await text(prompt('chat', { NOTE: 'All of this is fine.', MESSAGE: 'find the error' }));
    expect(out).toBe(MOCK_NO_ERROR_TEXT);
  });

  it('cites [1] when WEB_RESULTS is present', async () => {
    const web = '[1] Great Wall visibility — https://example.org/search/great-wall\nAstronauts say it is not visible.\n\n[2] Other — https://example.org/search/other';
    const out = await text(prompt('chat', { NOTE: note, WEB_RESULTS: web, MESSAGE: 'is the wall visible from space?' }));
    expect(out).toContain('[1]');
    expect(out).toContain('Great Wall visibility');
  });

  it('keeps citing the earlier web source when asked about it again (CHAT_HISTORY replay)', async () => {
    const history = [
      'user: is the wall visible from space?',
      'ai: Here is what I found: Great Wall visibility looks like a good place to start [1].',
      '(tools used then: web_search: [1] Great Wall visibility — https://example.org/search/great-wall)',
    ].join('\n');
    const out = await text(prompt('chat', { NOTE: note, CHAT_HISTORY: history, MESSAGE: 'what was your source?' }));
    expect(out).toContain('[1]');
    expect(out).toContain('https://example.org/search/great-wall');
    // Same, when the tool output is replayed on the same line as the earlier answer.
    const oneLine = 'ai: It is not visible [1]. (tools used then: web_search: [1] Wall myths — https://example.org/search/wall)';
    const out2 = await text(prompt('chat', { CHAT_HISTORY: oneLine, MESSAGE: 'Where did you get that?' }));
    expect(out2).toBe('My source was [1] Wall myths (https://example.org/search/wall), from the web search earlier in this chat.');
    // Without a source question, history alone does not change the answer.
    const out3 = await text(prompt('chat', { CHAT_HISTORY: oneLine, NEAR_CURSOR: 'Walls are long.', MESSAGE: 'ok' }));
    expect(out3).not.toContain('[1]');
  });

  it('"remember …" ends with a [[remember: …]] marker', async () => {
    const out = await text(prompt('chat', { NOTE: note, MESSAGE: 'remember that I teach 9th grade.' }));
    const m = MEMORY_MARKER_RE.exec(out);
    expect(m?.[1]).toBe('I teach 9th grade');
    expect(out.trimEnd().endsWith('[[remember: I teach 9th grade]]')).toBe(true);
  });

  it('otherwise echoes the question and the first sentence of NEAR_CURSOR', async () => {
    const out = await text(prompt('chat', { NOTE: note, NEAR_CURSOR: 'Closing thoughts. And a second one.', MESSAGE: 'how does this end?' }));
    expect(out).toBe('You asked: "how does this end?". The closest part of your note: "Closing thoughts.".');
  });

  it('falls back to the first excerpt when there is no NEAR_CURSOR', async () => {
    const out = await text(prompt('chat', { NOTE_EXCERPTS: '[part 4] First excerpt here. Second.\n\n[part 9] Later.', MESSAGE: 'hm' }));
    expect(out).toBe('You asked: "hm". The closest part of your note: "First excerpt here.".');
  });

  it('streams in ~12-character chunks', async () => {
    const chunks: StreamChunk[] = [];
    for await (const c of mock.stream({ messages: prompt('chat', { NOTE: note, MESSAGE: 'hello there, what is this?' }), json: false })) chunks.push(c);
    const deltas = chunks.filter((c) => c.type === 'delta') as { text: string }[];
    expect(deltas.length).toBeGreaterThan(2);
    for (const d of deltas.slice(0, -1)) expect(Array.from(d.text).length).toBe(12);
    expect(chunks.filter((c) => c.type === 'done')).toHaveLength(1);
  });
});

describe('mock: transport behaviour', () => {
  it('JSON tasks stream JSON whose text field can be extracted as it grows', async () => {
    let buf = '';
    let last = '';
    for await (const c of mock.stream({ messages: prompt('ask', { QUOTE: 'Cats are liquid in most situations.' }), json: true })) {
      if (c.type !== 'delta') continue;
      buf += c.text;
      const t = extractPartialStringField(buf, 'text');
      if (t !== null) { expect(t.startsWith(last)).toBe(true); last = t; }
    }
    expect(last).toBe((parseModelJson(buf) as ModelThreadOutput).text);
  });

  it('waits AI_MOCK_DELAY_MS before answering and reports usage', async () => {
    const slow = new MockProvider({ delayMs: 120 });
    const t0 = Date.now();
    const r = await slow.complete({ messages: prompt('read', { TARGET: target('Hello there friend, how are you?') }), json: true });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
    expect(r.model).toBe('mock');
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(r.usage.outputTokens).toBeGreaterThan(0);
  });

  it('an aborted signal rejects with ProviderError', async () => {
    const slow = new MockProvider({ delayMs: 500 });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(slow.complete({ messages: prompt('read', { TARGET: target('x') }), json: true, signal: ac.signal })).rejects.toBeInstanceOf(ProviderError);
  });

  it('unknown tasks give silence in JSON mode', async () => {
    const r = await mock.complete({ messages: [{ role: 'user', content: 'hello' }], json: true });
    expect(JSON.parse(r.text)).toEqual({ say: false });
  });

  it('speak returns a ~0.2s silent MP3 only when TTS is configured', async () => {
    expect(mock.speak).toBeUndefined();
    const tts = new MockProvider({ tts: true });
    const r = await tts.speak!('Hello', 'alloy', 1);
    expect(r.mime).toBe('audio/mpeg');
    expect(r.audio.equals(silentMp3())).toBe(true);
    expect(r.audio[0]).toBe(0xff);
    expect(r.audio[1] & 0xe0).toBe(0xe0); // frame sync
    // 8 frames x 1152 samples at 44.1 kHz ≈ 0.21 s
    expect(r.audio.length).toBe(8 * 104);
  });

  it('a [[mock-fail:<kind>]] in what the person wrote throws that kind of error (test-only)', async () => {
    const chat = (msg: string) => prompt('chat', { MESSAGE: msg });
    const e = await mock.complete({ messages: chat('Hi [[mock-fail:429]]'), json: false }).catch((x) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.status).toBe(429);
    const s = await (async () => { try { for await (const _ of mock.stream({ messages: chat('[[mock-fail:timeout]]'), json: false })) { /* drain */ } return null; } catch (x) { return x as ProviderError; } })();
    expect(s?.info?.code).toBe('timeout');
    const r = await mock.complete({ messages: prompt('read', { TARGET: target('[[mock-fail:refused]] The sky.') }), json: true }).catch((x) => x);
    expect(r.info?.code).toBe('unreachable');
    expect(await mock.complete({ messages: chat('[[mock-fail:bug]]'), json: false }).catch((x) => x)).not.toBeInstanceOf(ProviderError);
    for (const kind of ['401', '403', '404', 'quota', '500', '503', 'bad-url', 'cli-missing', 'cli-signin', 'too-large', 'not-json']) {
      expect(mockFailure(kind), kind).toBeInstanceOf(ProviderError);
    }
    expect(mockFailure('nope')).toBeNull();
    // Only the person's own words count: the phrase elsewhere (the note, history) does nothing.
    const ok = await mock.complete({ messages: prompt('chat', { MESSAGE: 'hello', NOTE: '[[mock-fail:429]]' }), json: false });
    expect(ok.text).toBeTruthy();
  });
  it('a [[mock-link:<url>]] in what the person wrote ends the text with a Markdown link (test-only)', async () => {
    const url = 'https://example.com/tides';
    const chat = await mock.complete({ messages: prompt('chat', { MESSAGE: `Where to read more? [[mock-link:${url}]]` }), json: false });
    expect(chat.text.endsWith(mockLinkText(url))).toBe(true);
    expect(mockLinkText(url)).toBe(`See [the reference](${url}).`);
    const reply = JSON.parse((await mock.complete({ messages: prompt('reply', { MESSAGE: `Is that so? [[mock-link:${url}]]`, QUOTE: 'q' }), json: true })).text);
    expect(reply.text).toContain(`(${url})`);
    const read = JSON.parse((await mock.complete({ messages: prompt('read', { TARGET: target(`${MOCK_FACTS[0].example} [[mock-link:${url}]]`) }), json: true })).text);
    expect(read.notes[0].text).toContain(`(${url})`);
    // Only the person's own words count.
    const plain = await mock.complete({ messages: prompt('chat', { MESSAGE: 'hello', NOTE: `[[mock-link:${url}]]` }), json: false });
    expect(plain.text).not.toContain(url);
  });
});
