// @vitest-environment jsdom
// OWNER: S18 voice. Read-aloud fallbacks (server TTS -> speechSynthesis -> silence), the queue,
// auto-speak, and dictation (hold Alt, double-tap hands-free, unsupported browsers).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { sessionStore } from '../../web/src/state/session';
import { initialNoteSession, noteSession, upsertThoughts } from '../../web/src/state/noteSession';
import {
  maybeAutoSpeak, resetSpeechCache, speakText, speechChunks, speechText, stopSpeaking, voiceStore,
} from '../../web/src/voice/speak';
import { watchAutoSpeak } from '../../web/src/voice/autoSpeak';
import {
  DictationController, dictationStore, initialDictationState, type RecognitionLike, type RecognitionResultEvent,
} from '../../web/src/voice/dictation';
import { useDictation } from '../../web/src/voice/useDictation';
import { VoiceHint } from '../../web/src/voice/VoiceHint';
import { DEFAULT_PREFS, type NoteMeta, type Thought } from '../../shared/types';

// ---------------------------------------------------------------- fakes

interface FakeUtterance { text: string; rate: number; voice: { name: string } | null; onend: (() => void) | null; onerror: (() => void) | null }

class FakeSynth {
  spoken: FakeUtterance[] = [];
  cancelled = 0;
  voices = [{ name: 'Daniel', lang: 'en-GB' }, { name: 'Amélie', lang: 'fr-CA' }];
  /** When false, utterances never end on their own (to test stop). */
  autoEnd = true;
  speak(u: FakeUtterance) {
    this.spoken.push(u);
    if (this.autoEnd) setTimeout(() => u.onend?.(), 0);
  }
  cancel() {
    this.cancelled += 1;
    const pending = this.spoken.slice();
    for (const u of pending) u.onerror?.();
  }
  getVoices() { return this.voices; }
  addEventListener() {}
  removeEventListener() {}
}

class FakeUtteranceCtor implements FakeUtterance {
  rate = 1;
  voice: { name: string } | null = null;
  lang = '';
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

interface FetchCall { method: string; url: string; body: any }
let fetchCalls: FetchCall[];
let speakStatus: { available: boolean; voices: string[] };
let postStatus: number;
let synth: FakeSynth;
let audios: FakeAudio[];
let playBehaviour: 'ok' | 'reject' | 'hang';

class FakeAudio {
  listeners: Record<string, (() => void)[]> = {};
  paused = false;
  constructor(public src: string) { audios.push(this); }
  addEventListener(ev: string, fn: () => void) { (this.listeners[ev] ??= []).push(fn); }
  fire(ev: string) { for (const fn of this.listeners[ev] ?? []) fn(); }
  play() {
    if (playBehaviour === 'reject') return Promise.reject(new Error('NotAllowedError'));
    setTimeout(() => this.fire('playing'), 0);
    if (playBehaviour === 'ok') setTimeout(() => this.fire('ended'), 5);
    return Promise.resolve();
  }
  pause() { this.paused = true; }
}

function installFetch() {
  fetchCalls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    fetchCalls.push({ method, url, body });
    if (url === '/api/speak' && method === 'GET') return new Response(JSON.stringify(speakStatus), { status: 200 });
    if (url === '/api/speak' && method === 'POST') {
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      if (postStatus !== 200) return new Response(JSON.stringify({ error: 'x', message: 'x' }), { status: postStatus });
      return new Response(new Uint8Array([0xff, 0xfb, 0x10, 0xc0]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    }
    return new Response('{}', { status: 404 });
  }));
}

function installSynth(present = true) {
  synth = new FakeSynth();
  if (present) {
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtteranceCtor);
  } else {
    vi.stubGlobal('speechSynthesis', undefined);
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
  }
}

const meta = (o: Partial<NoteMeta> = {}): NoteMeta => ({
  id: 'n1', folderId: null, title: 'T', readMode: 'auto', goal: '', personaId: null, webEnabled: false,
  voiceEnabled: true, cowriter: false, isWelcome: false, revision: 1, createdAt: 0, updatedAt: 0, ...o,
});

const thought = (id: string, o: Partial<Thought> = {}, text = 'Is that really visible from the Moon?'): Thought => ({
  id, noteId: 'n1', kind: 'question', status: 'open', pinned: false, origin: 'read', quote: 'q', blockId: null,
  occurrence: 0, personaId: null, personaVersionId: null, createdAt: Date.now(), updatedAt: Date.now(),
  messages: text ? [{ id: `${id}-m`, thoughtId: id, author: 'ai', text, svg: null, sources: [], createdAt: Date.now() }] : [],
  ...o,
});

// jsdom has no layout; ProseMirror asks for rects when it scrolls the selection into view.
const noRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
const zeroRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }) as DOMRect;
Range.prototype.getClientRects = noRects;
Range.prototype.getBoundingClientRect = zeroRect;
if (!Element.prototype.getClientRects) Element.prototype.getClientRects = noRects;
document.elementFromPoint = () => null;

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  stopSpeaking();
  resetSpeechCache();
  audios = [];
  playBehaviour = 'ok';
  speakStatus = { available: false, voices: [] };
  postStatus = 200;
  installFetch();
  installSynth(true);
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  sessionStore.patch({ prefs: { ...DEFAULT_PREFS }, ai: null });
  noteSession.set({ ...initialNoteSession, noteId: 'n1', meta: meta() });
  dictationStore.set({ ...initialDictationState });
});

afterEach(() => {
  stopSpeaking();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- text

describe('speechText / speechChunks', () => {
  it('strips Markdown, citations and links so only words are read', () => {
    expect(speechText('**Really?** The wall is _thin_ [1], see [the survey](https://x.org) and `code`.'))
      .toBe('Really? The wall is thin , see the survey and code.');
    expect(speechText('## Heading\n- one\n- two\n> quoted')).toBe('Heading one two quoted');
    expect(speechText('   ')).toBe('');
    expect(speechText('a. '.repeat(3000)).length).toBeLessThanOrEqual(4000);
  });

  it('splits long text into sentence-sized chunks', () => {
    const text = 'One short sentence. ' + 'word '.repeat(120) + 'end. Last one?';
    const chunks = speechChunks(text, 100);
    expect(chunks.every((c) => c.length <= 100)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' ').trim());
  });
});

// ---------------------------------------------------------------- read aloud

describe('speakText', () => {
  it('falls back to speechSynthesis when the server has no TTS', async () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, voiceSpeed: 1.25, voiceName: 'Daniel' } });
    await speakText('What would change if this were false?');
    expect(fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(synth.spoken.map((u) => u.text)).toEqual(['What would change if this were false?']);
    expect(synth.spoken[0].rate).toBe(1.25);
    expect(synth.spoken[0].voice?.name).toBe('Daniel');
    expect(voiceStore.get().speaking).toBe(false);
  });

  it('skips the status request when AI status already says there is no TTS', async () => {
    sessionStore.patch({ ai: { tts: false } as never });
    await speakText('Hello there.');
    expect(fetchCalls).toHaveLength(0);
    expect(synth.spoken).toHaveLength(1);
  });

  it('uses server TTS when available, with voice and speed', async () => {
    speakStatus = { available: true, voices: ['alloy', 'verse'] };
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, voiceName: 'verse', voiceSpeed: 0.9 } });
    const seen: string[] = [];
    const unsub = voiceStore.subscribe(() => { const s = voiceStore.get(); if (s.engine) seen.push(s.engine); });
    await speakText('Read me [2].');
    unsub();
    const post = fetchCalls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({ text: 'Read me .', voice: 'verse', speed: 0.9 });
    expect(audios).toHaveLength(1);
    expect(synth.spoken).toHaveLength(0);
    expect(seen).toContain('server');
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('sends no voice when the preferred voice is not a server voice', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, voiceName: 'Not a voice anywhere' } });
    await speakText('Hi.');
    expect(fetchCalls.find((c) => c.method === 'POST')?.body.voice).toBeNull();
  });

  it('prefers a device voice the user picked by name', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, voiceName: 'Amélie' } });
    await speakText('Bonjour.');
    expect(fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(synth.spoken[0].voice?.name).toBe('Amélie');
  });

  it('falls back to the browser for one item when the server refuses (429)', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    postStatus = 429;
    await speakText('First.');
    expect(synth.spoken.map((u) => u.text)).toEqual(['First.']);
    postStatus = 200;
    await speakText('Second.');
    expect(fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(2);
    expect(synth.spoken).toHaveLength(1);
  });

  it('stops asking the server after a 503', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    postStatus = 503;
    await speakText('One.');
    await speakText('Two.');
    expect(fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(synth.spoken.map((u) => u.text)).toEqual(['One.', 'Two.']);
  });

  it('falls back to the browser when audio playback is refused (autoplay)', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    playBehaviour = 'reject';
    await speakText('Blocked autoplay.');
    expect(synth.spoken.map((u) => u.text)).toEqual(['Blocked autoplay.']);
  });

  it('stays silent, without throwing, when the browser has no speech at all', async () => {
    installSynth(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await expect(speakText('Nothing can say this.')).resolves.toBeUndefined();
    expect(voiceStore.get().speaking).toBe(false);
  });

  it('stopSpeaking cancels the voice and drops the queue', async () => {
    synth.autoEnd = false;
    const a = speakText('Long one.');
    const b = speakText('Queued.', { queue: true });
    await tick(5);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Long one.']);
    stopSpeaking();
    await Promise.all([a, b]);
    expect(synth.cancelled).toBeGreaterThan(0);
    await tick(5);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Long one.']);
  });

  it('stops server audio mid-play', async () => {
    speakStatus = { available: true, voices: ['alloy'] };
    playBehaviour = 'hang';
    const p = speakText('Server audio.');
    await tick(10);
    expect(audios).toHaveLength(1);
    stopSpeaking();
    await p;
    expect(audios[0].paused).toBe(true);
  });

  it('interrupts by default, queues on request, and never doubles the same text', async () => {
    const a = speakText('Alpha.');
    const b = speakText('Beta.');
    const b2 = speakText('Beta.');
    const c = speakText('Gamma.', { queue: true });
    await Promise.all([a, b, b2, c]);
    const texts = synth.spoken.map((u) => u.text);
    expect(texts.filter((t) => t === 'Beta.')).toHaveLength(1);
    expect(texts.indexOf('Gamma.')).toBeGreaterThan(texts.indexOf('Beta.'));
  });

  it('can say the same text again after a stop', async () => {
    synth.autoEnd = false;
    void speakText('Again.');
    await tick(2);
    stopSpeaking();
    synth.autoEnd = true;
    await speakText('Again.');
    expect(synth.spoken.filter((u) => u.text === 'Again.')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- auto-speak

describe('auto-speak', () => {
  it('maybeAutoSpeak needs both the pref and the note voice toggle', async () => {
    await maybeAutoSpeak('Off by default.');
    expect(synth.spoken).toHaveLength(0);
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, autoSpeak: true } });
    noteSession.patch({ meta: meta({ voiceEnabled: false }) });
    await maybeAutoSpeak('Voice off in this note.');
    expect(synth.spoken).toHaveLength(0);
    noteSession.patch({ meta: meta({ voiceEnabled: true }) });
    await maybeAutoSpeak('Now it speaks.');
    expect(synth.spoken.map((u) => u.text)).toEqual(['Now it speaks.']);
  });

  it('speaks new read notes once, but not loaded history, user-initiated threads or with the pref off', async () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, autoSpeak: true } });
    noteSession.patch({ thoughts: [] });
    const stop = watchAutoSpeak(noteSession, 10);
    try {
      upsertThoughts([
        thought('old', { createdAt: Date.now() - 60 * 60 * 1000 }, 'Loaded with the note.'),
        thought('mine', { origin: 'ask' }, 'You asked for this one.'),
        thought('new1', {}, 'A brand new question?'),
      ]);
      await tick(40);
      expect(synth.spoken.map((u) => u.text)).toEqual(['A brand new question?']);
      // Updating the same thread does not repeat it.
      upsertThoughts([thought('new1', {}, 'A brand new question?')]);
      await tick(40);
      expect(synth.spoken).toHaveLength(1);

      sessionStore.patch({ prefs: { ...DEFAULT_PREFS, autoSpeak: false } });
      upsertThoughts([thought('new2', {}, 'Quiet please.')]);
      await tick(40);
      expect(synth.spoken).toHaveLength(1);
    } finally { stop(); }
  });

  it('waits for a streamed answer to settle before speaking', async () => {
    sessionStore.patch({ prefs: { ...DEFAULT_PREFS, autoSpeak: true } });
    const stop = watchAutoSpeak(noteSession, 30);
    try {
      upsertThoughts([thought('s1', { origin: 'answer' }, '')]);
      upsertThoughts([thought('s1', { origin: 'answer' }, 'Here is')]);
      await tick(10);
      upsertThoughts([thought('s1', { origin: 'answer' }, 'Here is one way in.')]);
      await tick(80);
      expect(synth.spoken.map((u) => u.text)).toEqual(['Here is one way in.']);
    } finally { stop(); }
  });
});

// ---------------------------------------------------------------- dictation

class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ((e: RecognitionResultEvent) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;
  constructor() { FakeRecognition.instances.push(this); }
  start() { this.started = true; }
  stop() { this.stopped = true; queueMicrotask(() => this.onend?.()); }
  abort() { this.aborted = true; }
  emit(transcript: string, isFinal = true) {
    const result = Object.assign([{ transcript }], { isFinal });
    this.onresult?.({ resultIndex: 0, results: [result] as never });
  }
  static last() { return FakeRecognition.instances[FakeRecognition.instances.length - 1]; }
}

function makeEditor(html = '<p>Hello</p>'): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = new Editor({ element: el, extensions: [StarterKit], content: html });
  editor.commands.focus('end');
  return editor;
}

const key = (type: 'keydown' | 'keyup', k: string, o: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent(type, { key: k, altKey: k === 'Alt' && type === 'keydown', bubbles: true, ...o }));

describe('dictation controller', () => {
  let editor: Editor;
  let c: DictationController;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecognition.instances = [];
    editor = makeEditor();
    c = new DictationController(() => editor, () => {}, { ctor: FakeRecognition, lang: 'en-US' });
    detach = c.attach(window);
  });
  afterEach(() => { detach(); c.destroy(); editor.destroy(); });

  it('hold Alt: listens after the hold delay, inserts final words at the cursor, stops on release', async () => {
    key('keydown', 'Alt');
    expect(FakeRecognition.instances).toHaveLength(0);
    vi.advanceTimersByTime(300);
    const rec = FakeRecognition.last();
    expect(rec.started).toBe(true);
    expect(rec.continuous).toBe(true);
    expect(rec.lang).toBe('en-US');
    expect(c.state).toMatchObject({ listening: true, mode: 'hold' });
    rec.emit('world is', false);
    expect(c.state.interim).toBe('world is');
    rec.emit('world is round');
    expect(editor.getText()).toBe('Hello world is round');
    key('keyup', 'Alt');
    expect(rec.stopped).toBe(true);
    expect(c.state).toMatchObject({ listening: false, mode: 'off' });
    // Final words that arrive after release still land.
    rec.emit('too.');
    expect(editor.getText()).toBe('Hello world is round too.');
    await Promise.resolve();
    expect(c.state.interim).toBe('');
  });

  it('a quick tap does nothing; a double-tap starts hands-free until the next tap', () => {
    key('keydown', 'Alt'); vi.advanceTimersByTime(80); key('keyup', 'Alt');
    expect(FakeRecognition.instances).toHaveLength(0);
    vi.advanceTimersByTime(100);
    key('keydown', 'Alt'); vi.advanceTimersByTime(80); key('keyup', 'Alt');
    expect(c.state.mode).toBe('handsfree');
    const rec = FakeRecognition.last();
    rec.emit('first thought.');
    rec.emit('second thought');
    expect(editor.getText()).toBe('Hello first thought. Second thought');
    vi.advanceTimersByTime(1000);
    key('keydown', 'Alt'); vi.advanceTimersByTime(50); key('keyup', 'Alt');
    expect(c.state.mode).toBe('off');
    expect(rec.stopped).toBe(true);
  });

  it('hands-free restarts when the engine ends after silence, and Escape stops it', () => {
    c.toggleHandsFree();
    const first = FakeRecognition.last();
    vi.advanceTimersByTime(5000);
    first.onend?.();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(c.state.listening).toBe(true);
    key('keydown', 'Escape');
    expect(c.state.mode).toBe('off');
  });

  it('gives up calmly when hands-free keeps ending immediately', () => {
    c.toggleHandsFree();
    for (let i = 0; i < 6; i++) FakeRecognition.last().onend?.();
    expect(c.state.mode).toBe('off');
    expect(c.state.error).toMatch(/keeps stopping/);
  });

  it('Alt used as a shortcut (Alt+Arrow) is not dictation', () => {
    key('keydown', 'Alt');
    key('keydown', 'ArrowLeft', { altKey: true });
    vi.advanceTimersByTime(500);
    key('keyup', 'Alt');
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it('ignores Alt while typing in another field', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    key('keydown', 'Alt');
    vi.advanceTimersByTime(500);
    key('keyup', 'Alt');
    expect(FakeRecognition.instances).toHaveLength(0);
    input.remove();
  });

  it('losing window focus mid-hold stops listening', () => {
    key('keydown', 'Alt');
    vi.advanceTimersByTime(300);
    window.dispatchEvent(new Event('blur'));
    expect(c.state.mode).toBe('off');
    expect(FakeRecognition.last().stopped).toBe(true);
  });

  it('reports a blocked microphone', () => {
    c.toggleHandsFree();
    FakeRecognition.last().onerror?.({ error: 'not-allowed' });
    expect(c.state).toMatchObject({ mode: 'off', listening: false });
    expect(c.state.error).toMatch(/Microphone access is blocked/);
  });

  it('spaces and capitalises around existing text', () => {
    editor.commands.setContent('<p>Done. Then</p><p></p>');
    editor.commands.focus('end');
    c.insert('new block');
    expect(editor.getJSON().content?.[1]).toMatchObject({ content: [{ text: 'New block' }] });
    // cursor between "Done." and " Then"
    editor.commands.setTextSelection(6);
    c.insert('really');
    expect(editor.getText({ blockSeparator: '|' })).toBe('Done. Really Then|New block');
    editor.commands.setContent('<p>word</p>');
    editor.commands.focus('end');
    c.insert(', said once');
    expect(editor.getText()).toBe('word, said once');
  });

  it('inserts speech as plain text, never as markup', () => {
    c.insert('<img src=x onerror=alert(1)> bold');
    expect(editor.getHTML()).not.toContain('<img');
    expect(editor.getText()).toContain('<img src=x onerror=alert(1)> bold');
  });

  it('without SpeechRecognition every key is a quiet no-op', () => {
    const none = new DictationController(() => editor, () => {}, { ctor: null });
    expect(none.supported).toBe(false);
    none.onKeyDown(new KeyboardEvent('keydown', { key: 'Alt' }));
    vi.advanceTimersByTime(500);
    none.toggleHandsFree();
    expect(none.state.mode).toBe('off');
  });
});

describe('useDictation + VoiceHint', () => {
  beforeEach(() => { FakeRecognition.instances = []; });

  it('is unsupported (and harmless) when the browser has no SpeechRecognition', () => {
    const editor = makeEditor();
    const { result } = renderHook(() => useDictation(editor as never, true));
    expect(result.current).toMatchObject({ listening: false, supported: false });
    render(<VoiceHint listening={false} />);
    expect(screen.getByTestId('voice-hint').textContent).toMatch(/isn.t available/);
    editor.destroy();
  });

  it('wires hold-to-speak through the webkit-prefixed constructor and shows listening', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const editor = makeEditor();
    const { result, unmount } = renderHook(() => useDictation(editor as never, true));
    expect(result.current.supported).toBe(true);
    render(<VoiceHint listening={result.current.listening} />);
    expect(screen.getByTestId('voice-hint').textContent).toMatch(/to speak · double-tap for hands-free/);

    act(() => { key('keydown', 'Alt'); });
    await act(async () => { await tick(320); });
    expect(result.current.listening).toBe(true);
    act(() => { FakeRecognition.last().emit('spoken words', false); });
    expect(screen.getByTestId('voice-interim').textContent).toBe('spoken words');
    act(() => { FakeRecognition.last().emit('spoken words'); });
    expect(editor.getText()).toBe('Hello spoken words');
    act(() => { key('keyup', 'Alt'); });
    expect(result.current.listening).toBe(false);

    // The mic button toggles hands-free too.
    act(() => { screen.getByTestId('voice-mic').click(); });
    expect(dictationStore.get().mode).toBe('handsfree');
    unmount();
    expect(dictationStore.get().mode).toBe('off');
    editor.destroy();
  });

  it('does nothing when the note voice toggle is off', () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    noteSession.patch({ meta: meta({ voiceEnabled: false }) });
    const editor = makeEditor();
    renderHook(() => useDictation(editor as never, false));
    const { container } = render(<VoiceHint listening={false} />);
    expect(container.textContent).toBe('');
    key('keydown', 'Alt');
    expect(FakeRecognition.instances).toHaveLength(0);
    editor.destroy();
  });
});
