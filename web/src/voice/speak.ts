// OWNER: S18 voice. Frozen exports used by S09 (read aloud), S11, S08 (auto-speak new notes):
//   speakText(text, opts?)  stopSpeaking()
// Server TTS (POST /api/speak) when GET /api/speak says it is available, else the browser's
// speechSynthesis. If the server fails for one item (limit, upstream error, autoplay refused),
// that item falls back to the browser. Nothing here ever throws to the caller.
//
// Extra exports (additions, not contract changes): speechText, speechChunks, voiceStore,
// useSpeaking, maybeAutoSpeak, autoSpeakEnabled, resetSpeechCache.
import { ROUTES, type SpeakStatus } from '../../../shared/api';
import { createStore, useStore } from '../lib/store';
import { sessionStore } from '../state/session';
import { noteSession } from '../state/noteSession';

/** Same limit as the server (server/voice/tts.ts MAX_SPEAK_CHARS). */
export const MAX_SPEAK_CHARS = 4000;

export interface SpeakOptions {
  /** Wait for whatever is speaking instead of interrupting it (auto-speak uses this). */
  queue?: boolean;
  /** Override the voice from prefs (server voice id or browser voice name). */
  voice?: string | null;
  /** Override prefs.voiceSpeed (0.75..1.5). */
  speed?: number;
}

export type SpeechEngine = 'server' | 'browser';

export interface VoiceState {
  speaking: boolean;
  engine: SpeechEngine | null;
  /** The (cleaned) text being spoken now. */
  text: string | null;
}

export const voiceStore = createStore<VoiceState>({ speaking: false, engine: null, text: null });

/** For UI: is something being read aloud right now? */
export function useSpeaking(): boolean {
  return useStore(voiceStore, (s) => s.speaking);
}

// ---------- text cleanup ----------

/** Turn AI Markdown into plain sentences worth hearing. */
export function speechText(md: string): string {
  let s = String(md ?? '');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1');
  s = s.replace(/\[\d{1,3}\]/g, '');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '');
  s = s.replace(/(\*\*|__|~~)(.+?)\1/g, '$2');
  s = s.replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?;:]|$)/g, '$1$2');
  s = s.replace(/`([^`]*)`/g, '$1');
  s = s.replace(/\$\$?([^$]+)\$\$?/g, '$1');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > MAX_SPEAK_CHARS) {
    const cut = s.slice(0, MAX_SPEAK_CHARS);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    s = end > MAX_SPEAK_CHARS * 0.5 ? cut.slice(0, end + 1) : cut;
  }
  return s;
}

/** Sentence-sized pieces: some browsers stop long utterances part-way. */
export function speechChunks(text: string, max = 220): string[] {
  const sentences = text.match(/[^.!?。！？]+[.!?。！？]*["')\]]*\s*/g) ?? [text];
  const out: string[] = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const sentence of sentences) {
    if (sentence.length > max) {
      push();
      const words = sentence.split(/\s+/);
      for (const w of words) {
        if ((cur + ' ' + w).length > max) push();
        cur = cur ? `${cur} ${w}` : w;
      }
      push();
      continue;
    }
    if ((cur + sentence).length > max) push();
    cur += sentence;
  }
  push();
  return out;
}

// ---------- server availability ----------

let statusPromise: Promise<SpeakStatus> | null = null;
const UNAVAILABLE: SpeakStatus = { available: false, voices: [] };

function serverStatus(): Promise<SpeakStatus> {
  if (sessionStore.get().ai?.tts === false) return Promise.resolve(UNAVAILABLE);
  if (!statusPromise) {
    statusPromise = fetch(ROUTES.speak, { method: 'GET', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) return UNAVAILABLE;
        const s = (await r.json()) as Partial<SpeakStatus>;
        return { available: !!s.available, voices: Array.isArray(s.voices) ? s.voices.filter((v) => typeof v === 'string') : [] };
      })
      .catch(() => UNAVAILABLE);
  }
  return statusPromise;
}

/** Forget the cached server status (after settings change, or in tests). */
export function resetSpeechCache(): void {
  statusPromise = null;
}

// ---------- queue ----------

interface Item { text: string; opts: SpeakOptions; resolve: () => void; promise: Promise<void> }
interface Playing { stop: () => void }

const queue: Item[] = [];
let current: Item | null = null;
let playing: Playing | null = null;
let generation = 0;
let pumping = false;

/**
 * Read `text` aloud. Interrupts anything already speaking unless `opts.queue`.
 * Resolves when this text has finished, was stopped, or could not be spoken.
 * Speaking the same text that is already playing or waiting is a no-op (so a read-along
 * auto-speak and the watcher in VoiceHint never double up).
 */
export function speakText(text: string, opts: SpeakOptions = {}): Promise<void> {
  const clean = speechText(text);
  if (!clean) return Promise.resolve();
  if (current?.text === clean) return current.promise;
  const waiting = queue.find((i) => i.text === clean);
  if (waiting) return waiting.promise;
  if (!opts.queue) stopSpeaking();
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  queue.push({ text: clean, opts, resolve, promise });
  void pump();
  return promise;
}

/** Stop speaking now and drop anything queued. */
export function stopSpeaking(): void {
  generation += 1;
  current = null;
  const dropped = queue.splice(0, queue.length);
  for (const i of dropped) i.resolve();
  playing?.stop();
  playing = null;
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  } catch { /* ignore */ }
}

/** Auto-speak a new AI note when the user turned it on (prefs) and the note's voice toggle is on. */
export function maybeAutoSpeak(text: string): Promise<void> {
  if (!autoSpeakEnabled()) return Promise.resolve();
  return speakText(text, { queue: true });
}

export function autoSpeakEnabled(): boolean {
  return !!sessionStore.get().prefs.autoSpeak && !!noteSession.get().meta?.voiceEnabled;
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const item = queue.shift() as Item;
      current = item;
      const gen = generation;
      try {
        await play(item, gen);
      } catch { /* never surface speech errors */ }
      current = null;
      item.resolve();
    }
  } finally {
    pumping = false;
    current = null;
    voiceStore.set({ speaking: false, engine: null, text: null });
  }
}

async function play(item: Item, gen: number): Promise<void> {
  const prefs = sessionStore.get().prefs;
  const speed = clamp(item.opts.speed ?? prefs.voiceSpeed ?? 1);
  const voice = item.opts.voice !== undefined ? item.opts.voice : prefs.voiceName;
  const status = await serverStatus();
  if (gen !== generation) return;
  // A device voice the user picked by name wins over the server's default voice.
  const wantsDeviceVoice = !!voice && !status.voices.includes(voice) && hasBrowserVoice(voice);
  if (status.available && !wantsDeviceVoice) {
    try {
      voiceStore.set({ speaking: true, engine: 'server', text: item.text });
      await playServer(item.text, voice && status.voices.includes(voice) ? voice : null, speed, gen);
      return;
    } catch (e) {
      if (gen !== generation) return;
      if ((e as { status?: number }).status === 503) statusPromise = Promise.resolve(UNAVAILABLE);
      // fall through to the browser voice for this item
    }
  }
  if (gen !== generation) return;
  voiceStore.set({ speaking: true, engine: 'browser', text: item.text });
  await playBrowser(item.text, voice, speed, gen);
}

function clamp(n: number): number {
  return Number.isFinite(n) ? Math.min(1.5, Math.max(0.75, n)) : 1;
}

class SpeakError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

async function playServer(text: string, voice: string | null, speed: number, gen: number): Promise<void> {
  const ac = new AbortController();
  let stopped = false;
  let finish: () => void = () => {};
  playing = { stop: () => { stopped = true; ac.abort(); finish(); } };
  const res = await fetch(ROUTES.speak, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, speed }),
    signal: ac.signal,
  });
  if (!res.ok) throw new SpeakError('speech failed', res.status);
  const blob = await res.blob();
  if (stopped || gen !== generation) return;
  if (typeof Audio === 'undefined' || typeof URL.createObjectURL !== 'function') throw new SpeakError('no audio element');
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  try {
    await new Promise<void>((resolve, reject) => {
      let started = false;
      finish = () => { audio.pause(); resolve(); };
      audio.addEventListener('playing', () => { started = true; });
      audio.addEventListener('ended', () => resolve());
      audio.addEventListener('error', () => (started ? resolve() : reject(new SpeakError('audio error'))));
      const p = audio.play();
      if (p && typeof p.then === 'function') p.then(() => { started = true; }, (err) => reject(err));
    });
  } finally {
    URL.revokeObjectURL(url);
    if (playing && !stopped) playing = null;
  }
}

function browserSynth(): { synth: SpeechSynthesis; Utterance: typeof SpeechSynthesisUtterance } | null {
  if (typeof window === 'undefined') return null;
  const synth = window.speechSynthesis;
  const Utterance = (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  if (!synth || !Utterance) return null;
  return { synth, Utterance };
}

async function playBrowser(text: string, voiceName: string | null, speed: number, gen: number): Promise<void> {
  const b = browserSynth();
  if (!b) return; // no speech in this browser: stay silent
  const { synth, Utterance } = b;
  const voice = voiceName ? (safeVoices(synth).find((v) => v.name === voiceName) ?? null) : null;
  const chunks = speechChunks(text);
  if (!chunks.length) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const end = () => { if (!done) { done = true; clearTimeout(guard); resolve(); } };
    playing = { stop: () => { try { synth.cancel(); } catch { /* ignore */ } end(); } };
    // Some engines never fire `end`; never let the queue stall.
    const guard = setTimeout(end, 8000 + (text.length / (12 * speed)) * 1000);
    chunks.forEach((chunk, i) => {
      const u = new Utterance(chunk);
      u.rate = speed;
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      if (i === chunks.length - 1) {
        u.onend = end;
        u.onerror = end;
      } else {
        u.onerror = end;
      }
      if (gen === generation) synth.speak(u);
    });
  });
}

function hasBrowserVoice(name: string): boolean {
  const b = browserSynth();
  return !!b && safeVoices(b.synth).some((v) => v.name === name);
}

function safeVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
  try { return synth.getVoices() ?? []; } catch { return []; }
}
