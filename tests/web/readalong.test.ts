// @vitest-environment jsdom
// OWNER: S08 readalong-client. The read-along loop and the user AI actions, driven by a headless
// Tiptap editor in jsdom with fake timers and a stubbed AI client.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import UniqueID from '@tiptap/extension-unique-id';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { MAX_TARGET_BLOCKS, MAX_TARGET_CHARS, MOCK_FACTS, type AiRequest, type AiResponse, type AiStreamEvent, type ReadRequest, type TargetBlock } from '../../shared/ai';
import { AI_CALL_NAME } from '../../shared/brand';
import { BLOCK_ID_ATTR, TEXTBLOCK_TYPES } from '../../shared/doc';
import { DEFAULT_PREFS, type NoteMeta, type Prefs, type Thought } from '../../shared/types';

vi.mock('../../web/src/ai/client', () => ({ callAi: vi.fn(), streamAi: vi.fn() }));
vi.mock('../../web/src/voice/speak', () => ({ speakText: vi.fn(async () => undefined), stopSpeaking: vi.fn() }));
vi.mock('../../web/src/threads/actions', () => ({ setThoughtStatus: vi.fn(async () => undefined), togglePin: vi.fn(async () => undefined) }));
vi.mock('../../web/src/lib/api', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../web/src/lib/api')>();
  return { ...m, api: { ...m.api, deleteThought: vi.fn(async () => ({ ok: true })) } };
});

import { callAi, streamAi } from '../../web/src/ai/client';
import { speakText } from '../../web/src/voice/speak';
import { setThoughtStatus } from '../../web/src/threads/actions';
import { api, ApiError } from '../../web/src/lib/api';
import { initialNoteSession, noteSession } from '../../web/src/state/noteSession';
import { sessionStore } from '../../web/src/state/session';
import { ReadAlongEngine, readStorageKey, BACKOFF_START_MS, MAX_SERVER_ATTEMPTS, PAUSE_MS, type EngineDeps } from '../../web/src/readalong/engine';
import { buildBatches, splitLongBlock, hashText, wordCount } from '../../web/src/readalong/batch';
import { readAlongStore, resetReadAlongState, stopReading, setCurrentEngine } from '../../web/src/readalong/store';
import { askAboutSelection, replyInThread, visualizeSelection, undoAutoResolve, _resetActionsForTests, AUTO_RESOLVE_MS } from '../../web/src/ai/actions';
import { installAskShortcut } from '../../web/src/readalong/askShortcut';
import { isPendingMessage } from '../../web/src/ai/context';
import { NOTICE_DRAW_FAILED, NOTICE_FAILED, NOTICE_LIMIT, NOTICE_READ_GAVE_UP, NOTICE_READ_RETRY } from '../../web/src/ai/errors';
import { createElement } from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { ReadingIndicator } from '../../web/src/readalong/ReadingIndicator';

const callAiMock = vi.mocked(callAi);
const streamAiMock = vi.mocked(streamAi);
const deleteMock = vi.mocked(api.deleteThought);

const FACT = MOCK_FACTS[0];
const DULL = 'I walked to the shop and bought some bread for later.';

// ---------------------------------------------------------------- helpers

function meta(p: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id: 'n1', folderId: null, title: 'Draft', readMode: 'auto', goal: '', personaId: null, webEnabled: false,
    voiceEnabled: false, cowriter: false, isWelcome: false, revision: 1, createdAt: 0, updatedAt: 0, ...p,
  };
}

function makeEditor(html = '<p>Start.</p>'): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      UniqueID.configure({ attributeName: BLOCK_ID_ATTR, types: [...TEXTBLOCK_TYPES] }),
    ],
    content: html,
  });
}

/** Run the deferred create tick (UniqueID assigns initial ids). */
async function settleEditor(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1);
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

let prefs: Prefs;
let storage: ReturnType<typeof memoryStorage>;
let editor: Editor;
let engine: ReadAlongEngine | null;

function start(m: NoteMeta = meta(), extra: Partial<EngineDeps> = {}): ReadAlongEngine {
  noteSession.set({ ...initialNoteSession, noteId: m.id, meta: m, editor: editor as never });
  engine = new ReadAlongEngine(editor, m, {
    callAi: (req) => callAiMock(req),
    getPrefs: () => prefs,
    aiEnabled: () => true,
    storage,
    ...extra,
  });
  setCurrentEngine(engine);
  return engine;
}

/** Append a new paragraph at the end, like typing Enter + text. */
function typeParagraph(text: string): void {
  const end = editor.state.doc.content.size;
  editor.commands.insertContentAt(end, { type: 'paragraph', content: [{ type: 'text', text }] });
}

/** Type text at the end of the last textblock. */
function typeAtEnd(text: string): void {
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.insertContent(text);
}

function blockOf(text: string) {
  let found: { pos: number; id: string; size: number } | null = null;
  editor.state.doc.descendants((n, pos) => {
    if (!found && n.isTextblock && n.textContent.includes(text)) found = { pos, id: String(n.attrs[BLOCK_ID_ATTR]), size: n.nodeSize };
    return !found;
  });
  if (!found) throw new Error(`no block with ${text}`);
  return found as { pos: number; id: string; size: number };
}

function thought(p: Partial<Thought> & { id: string; quote: string }): Thought {
  return {
    noteId: 'n1', kind: 'question', status: 'open', pinned: false, origin: 'read', blockId: null, occurrence: 0,
    personaId: null, personaVersionId: null, createdAt: 1, updatedAt: 1,
    messages: [{ id: `m-${p.id}`, thoughtId: p.id, author: 'ai', text: 'Is that so?', svg: null, sources: [], createdAt: 1 }],
    ...p,
  };
}

const usage = { used: 0, limit: null, remaining: null, periodStart: 0 };
function response(req: AiRequest, thoughts: Thought[] = [], extra: Partial<AiResponse> = {}): AiResponse {
  return { requestId: req.requestId, said: thoughts.length > 0, thoughts, usage, ...extra };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const readCalls = () => callAiMock.mock.calls.map((c) => c[0] as ReadRequest).filter((r) => r.task === 'read');

beforeEach(async () => {
  vi.useFakeTimers();
  prefs = { ...DEFAULT_PREFS };
  storage = memoryStorage();
  callAiMock.mockReset();
  streamAiMock.mockReset();
  deleteMock.mockClear();
  vi.mocked(speakText).mockClear();
  vi.mocked(setThoughtStatus).mockClear();
  callAiMock.mockImplementation(async (req) => response(req));
  resetReadAlongState();
  _resetActionsForTests();
  sessionStore.patch({ prefs: DEFAULT_PREFS, ai: null });
  engine = null;
  editor = makeEditor();
  await settleEditor();
});

afterEach(() => {
  engine?.destroy();
  setCurrentEngine(null);
  editor.destroy();
  noteSession.set({ ...initialNoteSession });
  vi.useRealTimers();
});

// ---------------------------------------------------------------- pure helpers

describe('batching helpers', () => {
  it('hashes ignore trailing whitespace, count words (incl. CJK)', () => {
    expect(hashText('A b c. ')).toBe(hashText('A  b c.'));
    expect(hashText('A b c.')).not.toBe(hashText('A b d.'));
    expect(wordCount('one two three')).toBe(3);
    expect(wordCount('这是一个很长的句子')).toBeGreaterThanOrEqual(4);
  });

  it('splits a long block at sentence boundaries into exact substrings within the limit', () => {
    const sentence = 'This is one fairly ordinary sentence that goes on for a while. ';
    const text = sentence.repeat(200).trim();
    const pieces = splitLongBlock(text, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) {
      expect(p.length).toBeLessThanOrEqual(1000);
      expect(text.includes(p)).toBe(true);
      expect(p.endsWith('.')).toBe(true);
    }
    expect(pieces.join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
  });

  it('hard-cuts a single sentence that is longer than the limit', () => {
    const text = 'word '.repeat(3000).trim() + '.';
    const pieces = splitLongBlock(text, MAX_TARGET_CHARS);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(MAX_TARGET_CHARS);
    expect(pieces.join(' ').replace(/\s+/g, ' ')).toBe(text);
  });

  it('builds batches in order within block and char limits', () => {
    const cands: TargetBlock[] = Array.from({ length: 20 }, (_, i) => ({ blockId: `b${i}`, text: `Block number ${i} says something. `.repeat(i === 7 ? 200 : 1) }));
    const batches = buildBatches(cands);
    const flat = batches.flat();
    expect([...new Set(flat.map((t) => t.blockId))]).toEqual(cands.map((c) => c.blockId));
    for (const b of batches) {
      expect(b.length).toBeLessThanOrEqual(MAX_TARGET_BLOCKS);
      expect(b.reduce((n, t) => n + t.text.length, 0)).toBeLessThanOrEqual(MAX_TARGET_CHARS);
    }
  });
});

// ---------------------------------------------------------------- idle timing

describe('idle timing', () => {
  it('waits 1600ms of idle (regular pace) before one read call', async () => {
    start();
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1599);
    expect(callAiMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    const req = readCalls()[0];
    expect(req.task).toBe('read');
    expect(req.noteId).toBe('n1');
    expect(req.targets).toEqual([{ blockId: blockOf(FACT.example).id, text: FACT.example }]);
    expect(req.noteText).toContain(FACT.example);
    await vi.advanceTimersByTimeAsync(5000);
    expect(callAiMock).toHaveBeenCalledTimes(1); // nothing changed since: no reread
  });

  it('keeps restarting the timer while the writer types', async () => {
    start();
    typeParagraph('The first part of a thought');
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      typeAtEnd(' and more');
    }
    expect(callAiMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    expect(callAiMock).toHaveBeenCalledTimes(1);
  });

  it('waits ~3200ms on the slow pace', async () => {
    prefs = { ...prefs, pace: 'slow' };
    start();
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(3199);
    expect(callAiMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callAiMock).toHaveBeenCalledTimes(1);
  });

  it('does not read blocks with fewer than 4 words', async () => {
    start();
    typeParagraph('Too short here');
    await vi.advanceTimersByTimeAsync(2000);
    expect(callAiMock).not.toHaveBeenCalled();
    typeAtEnd(' now it is long enough');
    await vi.advanceTimersByTimeAsync(1600);
    expect(callAiMock).toHaveBeenCalledTimes(1);
  });

  it('never reads on remote (Yjs-origin) changes', async () => {
    start();
    const tr = editor.state.tr.insert(editor.state.doc.content.size, editor.schema.nodes.paragraph.create({ [BLOCK_ID_ATTR]: 'remote-1' }, editor.schema.text(FACT.example)));
    tr.setMeta(ySyncPluginKey, { isChangeOrigin: true });
    editor.view.dispatch(tr);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callAiMock).not.toHaveBeenCalled();
  });

  it('formatting-only changes (bold, block ids) do not trigger a read', async () => {
    editor.commands.setContent(`<p>${DULL}</p>`);
    await settleEditor();
    start();
    editor.commands.selectAll();
    editor.commands.toggleBold();
    await vi.advanceTimersByTimeAsync(5000);
    expect(callAiMock).not.toHaveBeenCalled();
  });

  it('opening a note with no stored read map never rereads it', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p><p>${DULL}</p>`);
    await settleEditor();
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callAiMock).not.toHaveBeenCalled();
    expect(JSON.parse(storage.data.get(readStorageKey('n1')) ?? '{}')).toEqual({});
    typeAtEnd(' Then more text arrived here.');
    await vi.advanceTimersByTimeAsync(1600);
    expect(readCalls()).toHaveLength(1);
    expect(readCalls()[0].targets[0].text).toContain('Then more text arrived here.');
    expect(Object.keys(JSON.parse(storage.data.get(readStorageKey('n1'))!))).toContain(blockOf(DULL).id);
  });
});

// ---------------------------------------------------------------- code blocks

describe('code blocks', () => {
  it('waits while the caret is in a code block, then reads after it leaves', async () => {
    editor.commands.setContent('<p>Intro paragraph with words.</p><pre><code>let x = 1;</code></pre>');
    await settleEditor();
    start();
    typeParagraph(FACT.example);
    // caret into the code block and type there
    const code = blockOf('let x');
    editor.commands.setTextSelection(code.pos + code.size - 1);
    editor.commands.insertContent('\nlet y = x + 1 + 2 + 3;');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callAiMock).not.toHaveBeenCalled();
    // leave the code block
    editor.commands.setTextSelection(blockOf('Intro').pos + 2);
    await vi.advanceTimersByTimeAsync(1599);
    expect(callAiMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    expect(readCalls()[0].targets.map((t) => t.text)).toContain(FACT.example);
  });
});

// ---------------------------------------------------------------- big paste

describe('large paste', () => {
  it('a 600-paragraph paste is read completely, in order, across successive calls within limits', async () => {
    start();
    let inFlight = 0;
    let maxInFlight = 0;
    const totals: number[] = [];
    callAiMock.mockImplementation(async (req) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      totals.push(readAlongStore.get().total);
      expect(noteSession.get().reading).toBe(true);
      await Promise.resolve();
      inFlight--;
      return response(req);
    });
    const paras = Array.from({ length: 600 }, (_, i) => `Paragraph ${i} talks about topic ${i} in a few plain words.`);
    paras[300] = FACT.example; // a fact in the middle
    editor.commands.insertContentAt(editor.state.doc.content.size, paras.map((p) => `<p>${p}</p>`).join(''));
    await vi.advanceTimersByTimeAsync(1599);
    expect(callAiMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 200 && readCalls().length < 100; i++) await vi.advanceTimersByTimeAsync(0);
    const reqs = readCalls();
    expect(reqs).toHaveLength(100);
    expect(maxInFlight).toBe(1); // one request in flight at a time
    expect(totals[0]).toBe(100); // "Reading 1 of 100"
    const texts = reqs.flatMap((r) => r.targets.map((t) => t.text));
    expect(texts).toEqual(paras); // every block, in document order, nothing skipped in the middle
    const ids = reqs.flatMap((r) => r.targets.map((t) => t.blockId));
    expect(new Set(ids).size).toBe(600);
    for (const r of reqs) {
      expect(r.targets.length).toBeGreaterThanOrEqual(1);
      expect(r.targets.length).toBeLessThanOrEqual(MAX_TARGET_BLOCKS);
      expect(r.targets.reduce((n, t) => n + t.text.length, 0)).toBeLessThanOrEqual(MAX_TARGET_CHARS);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().reading).toBe(false);
    expect(readAlongStore.get()).toMatchObject({ phase: 'idle', total: 0, done: 0 });
  });

  it('shows progress and Stop clears the queue', async () => {
    start();
    const gate = deferred<void>();
    callAiMock.mockImplementation(async (req) => { await gate.promise; return response(req); });
    const paras = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} has a handful of ordinary words.`);
    editor.commands.insertContentAt(editor.state.doc.content.size, paras.map((p) => `<p>${p}</p>`).join(''));
    await vi.advanceTimersByTimeAsync(1600);
    expect(readAlongStore.get()).toMatchObject({ phase: 'reading', total: 10, done: 0 });
    stopReading();
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(readCalls()).toHaveLength(1);
    expect(readAlongStore.get().total).toBe(0);
    // stopped blocks are unread again: editing one reads it
    typeAtEnd(' Edited.');
    await vi.advanceTimersByTimeAsync(1600);
    expect(readCalls()).toHaveLength(2);
  });

  it('a single block longer than the char limit is split into several targets', async () => {
    start();
    const long = 'Here is a sentence that keeps the paragraph going. '.repeat(150).trim();
    typeParagraph(long);
    await vi.advanceTimersByTimeAsync(1600);
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
    const targets = readCalls().flatMap((r) => r.targets);
    expect(targets.length).toBeGreaterThan(1);
    expect(new Set(targets.map((t) => t.blockId)).size).toBe(1);
    for (const r of readCalls()) expect(r.targets.reduce((n, t) => n + t.text.length, 0)).toBeLessThanOrEqual(MAX_TARGET_CHARS);
  });
});

// ---------------------------------------------------------------- results

describe('results', () => {
  it('lands returned threads, and auto-speaks them when voice is on', async () => {
    prefs = { ...prefs, autoSpeak: true };
    start(meta({ voiceEnabled: true }));
    callAiMock.mockImplementation(async (req) => {
      const r = req as ReadRequest;
      return response(req, [thought({ id: 't1', quote: FACT.example, blockId: r.targets[0].blockId })]);
    });
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().thoughts.map((t) => t.id)).toEqual(['t1']);
    expect(speakText).toHaveBeenCalledWith('Is that so?');
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('drops (and deletes) a returned thread whose sentence was deleted mid-request', async () => {
    start();
    const d = deferred<AiResponse>();
    callAiMock.mockImplementation(() => d.promise);
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    const req = readCalls()[0];
    // the writer deletes the sentence while the request is out
    const b = blockOf(FACT.example);
    editor.commands.deleteRange({ from: b.pos + 1, to: b.pos + b.size - 1 });
    d.resolve(response(req, [thought({ id: 'gone', quote: FACT.example, blockId: b.id })]));
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().thoughts).toEqual([]);
    expect(deleteMock).toHaveBeenCalledWith('gone');
  });

  it('discards a response that lands after the writer moved to another note', async () => {
    start();
    const d = deferred<AiResponse>();
    callAiMock.mockImplementation(() => d.promise);
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    noteSession.patch({ noteId: 'other' });
    d.resolve(response(readCalls()[0], [thought({ id: 't1', quote: FACT.example })]));
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().thoughts).toEqual([]);
  });
});

// ---------------------------------------------------------------- invocations & modes

function answerStream(text = 'Here is one way in.') {
  streamAiMock.mockImplementation(async (req: AiRequest, onEvent: (e: AiStreamEvent) => void) => {
    const r = req as Extract<AiRequest, { task: 'answer' }>;
    onEvent({ type: 'start', requestId: r.requestId, thoughtId: r.thoughtId, messageId: 'm1' });
    onEvent({ type: 'delta', text: text.slice(0, 5) });
    onEvent({ type: 'delta', text: text.slice(5) });
    return response(req, [thought({ id: r.thoughtId, quote: r.invocation, kind: 'answer', origin: 'answer', blockId: r.blockId })]);
  });
}

describe('call-name invocations and read modes', () => {
  it('"Only when asked": a fact gets no read, but "<name>, ..." gets an answer', async () => {
    start(meta({ readMode: 'ask' }));
    answerStream();
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(5000);
    expect(callAiMock).not.toHaveBeenCalled();
    expect(streamAiMock).not.toHaveBeenCalled();

    const ask = `${AI_CALL_NAME}, why does that matter?`;
    typeParagraph(ask);
    await vi.advanceTimersByTimeAsync(1600);
    expect(callAiMock).not.toHaveBeenCalled();
    expect(streamAiMock).toHaveBeenCalledTimes(1);
    const req = streamAiMock.mock.calls[0][0] as Extract<AiRequest, { task: 'answer' }>;
    expect(req.task).toBe('answer');
    expect(req.invocation).toBe(ask);
    expect(req.blockId).toBe(blockOf(ask).id);
    await vi.advanceTimersByTimeAsync(0);
    const t = noteSession.get().thoughts;
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ quote: ask, origin: 'answer' });
    // the same sentence is never answered twice
    typeParagraph('Some other words here now.');
    await vi.advanceTimersByTimeAsync(5000);
    expect(streamAiMock).toHaveBeenCalledTimes(1);
  });

  it('in "reads along" mode an invocation is answered instead of read', async () => {
    start();
    answerStream();
    typeParagraph(`I wonder about this. ${AI_CALL_NAME}, what am I missing?`);
    await vi.advanceTimersByTimeAsync(1600);
    expect(streamAiMock).toHaveBeenCalledTimes(1);
    expect((streamAiMock.mock.calls[0][0] as Extract<AiRequest, { task: 'answer' }>).invocation).toBe(`${AI_CALL_NAME}, what am I missing?`);
    expect(readCalls()).toHaveLength(0);
  });

  it('streams the answer into an optimistic thread', async () => {
    start(meta({ readMode: 'ask' }));
    const gate = deferred<void>();
    let seen = '';
    streamAiMock.mockImplementation(async (req: AiRequest, onEvent: (e: AiStreamEvent) => void) => {
      const r = req as Extract<AiRequest, { task: 'answer' }>;
      onEvent({ type: 'delta', text: 'Here is ' });
      seen = noteSession.get().thoughts[0].messages[0].text;
      await gate.promise;
      return response(req, [thought({ id: r.thoughtId, quote: r.invocation, kind: 'answer' })]);
    });
    typeParagraph(`${AI_CALL_NAME}, explain this?`);
    await vi.advanceTimersByTimeAsync(1600);
    expect(seen).toBe('Here is ');
    expect(isPendingMessage(noteSession.get().thoughts[0].messages[0])).toBe(true);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(isPendingMessage(noteSession.get().thoughts[0].messages[0])).toBe(false);
  });

  it('an unfinished invocation the writer is still typing waits for its end', async () => {
    start(meta({ readMode: 'ask' }));
    answerStream();
    typeParagraph(`${AI_CALL_NAME}, how does this`);
    await vi.advanceTimersByTimeAsync(5000);
    expect(streamAiMock).not.toHaveBeenCalled();
    typeAtEnd(' work?');
    await vi.advanceTimersByTimeAsync(1600);
    expect(streamAiMock).toHaveBeenCalledTimes(1);
    expect((streamAiMock.mock.calls[0][0] as Extract<AiRequest, { task: 'answer' }>).invocation).toBe(`${AI_CALL_NAME}, how does this work?`);
  });

  it('switching to "Only when asked" drops queued reads', async () => {
    start();
    const gate = deferred<void>();
    callAiMock.mockImplementation(async (req) => { await gate.promise; return response(req); });
    const paras = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} has a handful of ordinary words.`);
    editor.commands.insertContentAt(editor.state.doc.content.size, paras.map((p) => `<p>${p}</p>`).join(''));
    await vi.advanceTimersByTimeAsync(1600);
    engine!.setMeta(meta({ readMode: 'ask' }));
    gate.resolve();
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
    expect(readCalls()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- failures

describe('failures never block writing', () => {
  it('429: pauses with one calm notice; typing keeps working; resumes after the pause', async () => {
    start();
    callAiMock.mockRejectedValueOnce(new ApiError(429, 'limit', '', { error: 'limit', message: '' }));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().aiNotice).toBe(NOTICE_LIMIT);
    expect(readAlongStore.get().phase).toBe('paused');
    expect(noteSession.get().reading).toBe(false);
    // writing continues, no calls while paused
    typeParagraph('Still writing happily along here.');
    expect(editor.getText()).toContain('Still writing happily along here.');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    // after the pause the next idle reads everything that was left, and the notice clears
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    typeAtEnd(' More.');
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    const last = readCalls().at(-1)!;
    expect(last.targets.map((t) => t.text)).toEqual([FACT.example, 'Still writing happily along here. More.']);
    expect(noteSession.get().aiNotice).toBeNull();
  });

  it('503: pauses with the server message as the notice', async () => {
    start();
    callAiMock.mockRejectedValueOnce(new ApiError(503, 'ai_unavailable', 'Margin notes are off on this server.', null));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().aiNotice).toBe('Margin notes are off on this server.');
    expect(readAlongStore.get().phase).toBe('paused');
  });

  it('offline: puts the batch back and retries with backoff 2s, 4s, ... then succeeds', async () => {
    start();
    callAiMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(async (req) => response(req, [thought({ id: 't1', quote: FACT.example })]));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    expect(readAlongStore.get().phase).toBe('offline');
    expect(noteSession.get().aiNotice).toBeNull(); // offline is a quiet state, not a notice
    await vi.advanceTimersByTimeAsync(BACKOFF_START_MS - 1);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(callAiMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(BACKOFF_START_MS * 2 - 1);
    expect(callAiMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(callAiMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(noteSession.get().thoughts.map((t) => t.id)).toEqual(['t1']);
    expect(readAlongStore.get().phase).toBe('idle');
    // same request content each time
    expect(readCalls().map((r) => r.targets)).toEqual([readCalls()[0].targets, readCalls()[0].targets, readCalls()[0].targets]);
  });

  it('a model failure says so, with the server\'s detail, retries, and clears on success', async () => {
    start();
    const detail = { engine: 'OpenAI-compatible', model: 'gpt-x', status: 401, code: 'auth' as const, message: 'The AI service rejected the API key.', hint: 'Check the API key.' };
    callAiMock
      .mockRejectedValueOnce(new ApiError(502, 'model_error', 'The AI could not answer just now. Try again in a moment.', { error: 'model_error', message: 'x', errorDetail: detail }))
      .mockImplementation(async (req) => response(req, [thought({ id: 't1', quote: FACT.example })]));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    expect(readAlongStore.get().phase).toBe('retrying');
    expect(noteSession.get().aiNotice).toBe(NOTICE_READ_RETRY);
    expect(noteSession.get().aiNoticeDetail).toEqual(detail);
    await vi.advanceTimersByTimeAsync(BACKOFF_START_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(callAiMock).toHaveBeenCalledTimes(2);
    expect(noteSession.get().aiNotice).toBeNull();
    expect(noteSession.get().aiNoticeDetail).toBeNull();
    expect(readAlongStore.get().phase).toBe('idle');
  });

  it('a model failure that keeps happening gives up with the detail still on show', async () => {
    start();
    const detail = { engine: 'Claude Code', code: 'cli_signed_out' as const, message: 'Sign in to Claude Code in a terminal on the server first.', status: 401 };
    callAiMock.mockRejectedValue(new ApiError(502, 'model_error', 'x', { error: 'model_error', message: 'x', errorDetail: detail }));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(callAiMock).toHaveBeenCalledTimes(MAX_SERVER_ATTEMPTS);
    expect(noteSession.get().aiNotice).toBe(NOTICE_READ_GAVE_UP);
    expect(noteSession.get().aiNoticeDetail).toEqual(detail);
    expect(readAlongStore.get().phase).not.toBe('retrying');
  });

  it('coming back online retries at once', async () => {
    start();
    callAiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(0);
    expect(callAiMock).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(callAiMock).toHaveBeenCalledTimes(2);
  });

  it('AI disabled: no calls at all', async () => {
    start(meta(), { aiEnabled: () => false });
    typeParagraph(FACT.example);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callAiMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- user actions

describe('user actions', () => {
  function selectText(text: string) {
    const b = blockOf(text);
    const start = editor.state.doc.textBetween(b.pos + 1, b.pos + b.size - 1).indexOf(text);
    editor.commands.setTextSelection({ from: b.pos + 1 + start, to: b.pos + 1 + start + text.length });
  }

  function askStream() {
    streamAiMock.mockImplementation(async (req: AiRequest, onEvent: (e: AiStreamEvent) => void) => {
      const r = req as Extract<AiRequest, { task: 'ask' }>;
      onEvent({ type: 'delta', text: 'What would ' });
      onEvent({ type: 'delta', text: 'change?' });
      return response(req, [thought({ id: r.thoughtId, quote: r.quote, origin: 'ask', blockId: r.blockId })]);
    });
  }

  it('Mod-Enter on a selection asks about it (quote = the selection, one call)', async () => {
    editor.commands.setContent(`<p>${DULL} ${FACT.example}</p>`);
    await settleEditor();
    start();
    askStream();
    const uninstall = installAskShortcut(editor);
    selectText(FACT.example);
    const ev = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true });
    editor.view.someProp('handleKeyDown', (f) => f(editor.view, ev));
    await vi.advanceTimersByTimeAsync(0);
    expect(streamAiMock).toHaveBeenCalledTimes(1);
    const req = streamAiMock.mock.calls[0][0] as Extract<AiRequest, { task: 'ask' }>;
    expect(req).toMatchObject({ task: 'ask', quote: FACT.example, blockId: blockOf(FACT.example).id, noteId: 'n1' });
    const t = noteSession.get().thoughts;
    expect(t).toHaveLength(1);
    expect(t[0].id).toBe(req.thoughtId);
    expect(noteSession.get().activeThoughtId).toBe(req.thoughtId);
    // a second trigger (toolbar button) for the same selection right away is the same ask
    await askAboutSelection(editor);
    expect(streamAiMock).toHaveBeenCalledTimes(1);
    // the doc was not changed by the shortcut (no hard break inserted)
    expect(editor.getText()).toBe(`${DULL} ${FACT.example}`);
    uninstall();
  });

  it('"Ask…" sends the message; an empty selection does nothing', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p>`);
    await settleEditor();
    start();
    askStream();
    editor.commands.setTextSelection(3);
    await askAboutSelection(editor, 'is this right');
    expect(streamAiMock).not.toHaveBeenCalled();
    selectText('Great Wall');
    await askAboutSelection(editor, '  is this right ');
    expect((streamAiMock.mock.calls[0][0] as Extract<AiRequest, { task: 'ask' }>).message).toBe('is this right');
  });

  it('a failed ask removes the optimistic thread and shows the calm notice', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p>`);
    await settleEditor();
    start();
    streamAiMock.mockRejectedValueOnce(new ApiError(429, 'limit', 'Limit reached for now.', null));
    selectText(FACT.example);
    await askAboutSelection(editor);
    expect(noteSession.get().thoughts).toEqual([]);
    expect(noteSession.get().aiNotice).toBe('Limit reached for now.');
    expect(noteSession.get().reading).toBe(false);
  });

  it('a model failure on an ask carries the detail to the notice', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p>`);
    await settleEditor();
    start();
    const detail = { engine: 'OpenAI-compatible', model: 'gpt-x', status: 429, code: 'rate_limit' as const, message: 'Slow down.' };
    streamAiMock.mockRejectedValueOnce(new ApiError(502, 'model_error', 'The AI could not answer just now.', { error: 'model_error', message: 'x', errorDetail: detail }));
    selectText(FACT.example);
    await askAboutSelection(editor);
    expect(noteSession.get().aiNotice).toBe(NOTICE_FAILED);
    expect(noteSession.get().aiNoticeDetail).toEqual(detail);
  });

  it('a sketch that fails shows the thread\'s calm line and a notice with the detail', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p>`);
    await settleEditor();
    start();
    const detail = { engine: 'OpenAI-compatible', model: 'gpt-x', status: 504, code: 'timeout' as const, message: 'The AI took too long to answer.' };
    callAiMock.mockImplementation(async (req) => {
      if (req.task === 'visualize') return response(req, [thought({ id: req.thoughtId, quote: req.quote, kind: 'sketch', origin: 'visualize' })], { drawing: true });
      if (req.task === 'draw') return response(req, [thought({ id: req.thoughtId, quote: FACT.example, kind: 'sketch' })], { errorDetail: detail });
      return response(req);
    });
    selectText(FACT.example);
    await visualizeSelection(editor);
    expect(noteSession.get().aiNotice).toBe(NOTICE_DRAW_FAILED);
    expect(noteSession.get().aiNoticeDetail).toEqual(detail);
  });

  it('"Sketch it" visualizes, then draws', async () => {
    editor.commands.setContent(`<p>${FACT.example}</p>`);
    await settleEditor();
    start();
    callAiMock.mockImplementation(async (req) => {
      if (req.task === 'visualize') return response(req, [thought({ id: req.thoughtId, quote: req.quote, kind: 'sketch', origin: 'visualize' })], { drawing: true });
      if (req.task === 'draw') {
        const t = thought({ id: req.thoughtId, quote: FACT.example, kind: 'sketch' });
        t.messages.push({ id: 'svg1', thoughtId: req.thoughtId, author: 'ai', text: 'A sketch', svg: '<svg/>', sources: [], createdAt: 2 });
        return response(req, [t]);
      }
      return response(req);
    });
    selectText(FACT.example);
    await visualizeSelection(editor);
    expect(callAiMock.mock.calls.map((c) => c[0].task)).toEqual(['visualize', 'draw']);
    expect(noteSession.get().thoughts[0].messages.some((m) => m.svg)).toBe(true);
  });

  it('reply streams under the writer\'s message and auto-resolves on "resolved" with undo', async () => {
    start();
    noteSession.patch({ thoughts: [thought({ id: 't1', quote: 'Start.' })] });
    streamAiMock.mockImplementation(async (req: AiRequest, onEvent: (e: AiStreamEvent) => void) => {
      const r = req as Extract<AiRequest, { task: 'reply' }>;
      const mid = noteSession.get().thoughts[0].messages;
      expect(mid.map((m) => m.author)).toEqual(['ai', 'user', 'ai']);
      expect(mid[1]).toMatchObject({ id: r.messageId, text: 'thanks, got it' });
      onEvent({ type: 'delta', text: 'Glad it helped.' });
      const t = thought({ id: 't1', quote: 'Start.' });
      t.messages.push({ id: r.messageId, thoughtId: 't1', author: 'user', text: r.message, svg: null, sources: [], createdAt: 2 });
      t.messages.push({ id: 'a2', thoughtId: 't1', author: 'ai', text: 'Glad it helped.', svg: null, sources: [], createdAt: 3 });
      return response(req, [t], { resolved: true });
    });
    await replyInThread('t1', 'thanks, got it');
    expect(noteSession.get().thoughts[0].messages).toHaveLength(3);
    expect(setThoughtStatus).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTO_RESOLVE_MS);
    expect(setThoughtStatus).toHaveBeenCalledWith('t1', 'resolved');
    expect(readAlongStore.get().undo?.thoughtId).toBe('t1');
    await undoAutoResolve();
    expect(setThoughtStatus).toHaveBeenLastCalledWith('t1', 'open');
    expect(readAlongStore.get().undo).toBeNull();
  });

  it('a failed reply restores the thread and rejects so the reply box keeps the text', async () => {
    start();
    const before = thought({ id: 't1', quote: 'Start.' });
    noteSession.patch({ thoughts: [before] });
    streamAiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(replyInThread('t1', 'what about X?')).rejects.toBeTruthy();
    expect(noteSession.get().thoughts[0].messages).toEqual(before.messages);
    expect(noteSession.get().aiNotice).toBeTruthy();
  });
});

// ---------------------------------------------------------------- indicator

describe('ReadingIndicator', () => {
  afterEach(() => cleanup());

  it('shows the ink dot, "Reading n of m · Stop", and the offline state', async () => {
    start();
    const gate = deferred<void>();
    callAiMock.mockImplementation(async (req) => { await gate.promise; return response(req); });
    render(createElement(ReadingIndicator));
    expect(screen.queryByTestId('reading-indicator')).toBeNull();
    const paras = Array.from({ length: 18 }, (_, i) => `Paragraph ${i} has a handful of ordinary words.`);
    await act(async () => {
      editor.commands.insertContentAt(editor.state.doc.content.size, paras.map((p) => `<p>${p}</p>`).join(''));
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.getByTestId('reading-progress').textContent).toContain('Reading 1 of 3');
    await act(async () => {
      fireEvent.click(screen.getByTestId('reading-stop'));
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(readCalls()).toHaveLength(1);
    expect(screen.queryByTestId('reading-progress')).toBeNull();

    callAiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => {
      typeAtEnd(' Again.');
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.getByTestId('reading-offline')).toBeTruthy();
  });
});
