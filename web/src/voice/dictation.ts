// OWNER: S18 voice. Framework-free dictation controller (used by useDictation, unit-tested directly).
//   Hold Alt (about 250ms)  -> listen while held; release to stop.
//   Double-tap Alt          -> hands-free until Alt is tapped again (or Escape).
// Final results are inserted at the editor cursor as plain text. Interim words are shown by
// VoiceHint through dictationStore. Without SpeechRecognition every method is a quiet no-op.
import type { Editor } from '@tiptap/core';
import { createStore } from '../lib/store';

// Minimal shapes of the Web Speech API (not in every TS lib; prefixed in Chromium/Safari).
export interface RecognitionAlternative { transcript: string; confidence?: number }
export interface RecognitionResult { readonly isFinal: boolean; readonly length: number; [i: number]: RecognitionAlternative }
export interface RecognitionResultEvent { resultIndex: number; results: { readonly length: number; [i: number]: RecognitionResult } }
export interface RecognitionErrorEvent { error: string; message?: string }
export interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives?: number;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onerror: ((e: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionCtor = new () => RecognitionLike;

/** The browser's SpeechRecognition constructor, or null when unsupported. */
export function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isDictationSupported(): boolean {
  return recognitionCtor() !== null;
}

export type DictationMode = 'off' | 'hold' | 'handsfree';

export interface DictationState {
  listening: boolean;
  mode: DictationMode;
  /** Words heard but not final yet. */
  interim: string;
  /** Calm, user-facing message when the microphone can't be used. */
  error: string | null;
}

export const initialDictationState: DictationState = { listening: false, mode: 'off', interim: '', error: null };

/** Live dictation state for VoiceHint (one editor is open at a time). */
export const dictationStore = createStore<DictationState>({ ...initialDictationState });

export interface DictationOptions {
  /** How long Alt must be held before listening starts. */
  holdMs?: number;
  /** Max gap between two taps for a double-tap. */
  doubleTapMs?: number;
  ctor?: RecognitionCtor | null;
  lang?: string;
  now?: () => number;
}

const FATAL_ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in the browser to dictate.',
  'service-not-allowed': 'Speech recognition is turned off in this browser.',
  'audio-capture': 'No microphone was found.',
  'language-not-supported': 'Dictation does not support this language here.',
};

function isAltOnly(e: KeyboardEvent): boolean {
  return e.key === 'Alt' && !e.ctrlKey && !e.metaKey && !e.shiftKey;
}

export class DictationController {
  state: DictationState = { ...initialDictationState };
  private rec: RecognitionLike | null = null;
  private altDown = false;
  private comboUsed = false;
  private downAt = 0;
  private lastTapAt = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private quickEnds = 0;
  private readonly holdMs: number;
  private readonly doubleTapMs: number;
  private readonly ctor: RecognitionCtor | null;
  private readonly now: () => number;
  private readonly lang: string;

  constructor(
    private getEditor: () => Editor | null,
    private onChange: (s: DictationState) => void = () => {},
    opts: DictationOptions = {},
  ) {
    this.holdMs = opts.holdMs ?? 250;
    this.doubleTapMs = opts.doubleTapMs ?? 400;
    this.ctor = opts.ctor !== undefined ? opts.ctor : recognitionCtor();
    this.now = opts.now ?? (() => Date.now());
    this.lang = opts.lang
      || (typeof document !== 'undefined' ? document.documentElement.lang : '')
      || (typeof navigator !== 'undefined' ? navigator.language : '')
      || '';
  }

  get supported(): boolean {
    return this.ctor !== null;
  }

  /** Listen for Alt on `target` (window). Returns a detach function. */
  attach(target: Window): () => void {
    const down = (e: KeyboardEvent) => this.onKeyDown(e);
    const up = (e: KeyboardEvent) => this.onKeyUp(e);
    const blur = () => this.onBlur();
    target.addEventListener('keydown', down, true);
    target.addEventListener('keyup', up, true);
    target.addEventListener('blur', blur);
    return () => {
      target.removeEventListener('keydown', down, true);
      target.removeEventListener('keyup', up, true);
      target.removeEventListener('blur', blur);
    };
  }

  onKeyDown(e: KeyboardEvent): void {
    if (!this.supported) return;
    if (e.key === 'Alt') {
      if (e.repeat || this.altDown) return;
      if (!isAltOnly(e)) return;
      if (!this.focusAllowsDictation()) return;
      this.altDown = true;
      this.comboUsed = false;
      this.downAt = this.now();
      this.clearHold();
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        if (this.altDown && !this.comboUsed && this.state.mode === 'off') this.start('hold');
      }, this.holdMs);
      return;
    }
    if (this.altDown) {
      // Alt+key is a shortcut (word jumps, menus), not dictation.
      this.comboUsed = true;
      this.clearHold();
    }
    if (e.key === 'Escape' && this.state.mode !== 'off') {
      this.stop();
    }
  }

  onKeyUp(e: KeyboardEvent): void {
    if (e.key !== 'Alt' || !this.altDown) return;
    this.altDown = false;
    this.clearHold();
    const held = this.now() - this.downAt;
    if (this.state.mode === 'hold') {
      e.preventDefault(); // keep Firefox/Windows from focusing the menu bar
      this.stop();
      return;
    }
    if (this.comboUsed || held >= this.holdMs) return;
    // A tap.
    e.preventDefault();
    if (this.state.mode === 'handsfree') {
      this.lastTapAt = 0;
      this.stop();
      return;
    }
    const t = this.now();
    if (this.lastTapAt && t - this.lastTapAt <= this.doubleTapMs) {
      this.lastTapAt = 0;
      this.start('handsfree');
    } else {
      this.lastTapAt = t;
    }
  }

  onBlur(): void {
    this.altDown = false;
    this.clearHold();
    if (this.state.mode === 'hold') this.stop();
  }

  /** For a mic button: start or stop hands-free dictation. */
  toggleHandsFree(): void {
    if (this.state.mode === 'off') this.start('handsfree');
    else this.stop();
  }

  start(mode: Exclude<DictationMode, 'off'>): void {
    if (!this.ctor || !this.getEditor()) return;
    if (this.rec) this.detachRec(this.rec, true);
    this.quickEnds = 0;
    this.set({ mode, listening: true, interim: '', error: null });
    this.startRecognition();
  }

  /** Stop listening; words already spoken are still delivered as final results. */
  stop(): void {
    const rec = this.rec;
    this.set({ mode: 'off', listening: false, interim: '' });
    if (!rec) return;
    try { rec.stop(); } catch { this.detachRec(rec, true); return; }
    // If the engine never ends, let go after a few seconds.
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => { if (this.rec === rec) this.detachRec(rec, true); }, 4000);
  }

  destroy(): void {
    this.clearHold();
    if (this.stopTimer) clearTimeout(this.stopTimer);
    if (this.rec) this.detachRec(this.rec, true);
    this.altDown = false;
    this.set({ ...initialDictationState });
  }

  // ---------- internals ----------

  private startRecognition(): void {
    const Ctor = this.ctor;
    if (!Ctor) return;
    let rec: RecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      this.set({ mode: 'off', listening: false, error: 'Dictation could not start in this browser.' });
      return;
    }
    rec.continuous = true;
    rec.interimResults = true;
    if (this.lang) rec.lang = this.lang;
    rec.onresult = (ev) => this.handleResult(ev);
    rec.onerror = (ev) => {
      const msg = FATAL_ERRORS[ev?.error];
      if (msg) {
        this.set({ mode: 'off', listening: false, interim: '', error: msg });
      }
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.rec = null;
      if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
      if (this.state.mode === 'handsfree') {
        // Engines end after silence; keep listening, but not in a tight failure loop.
        this.quickEnds = this.now() - this.startedAt < 1000 ? this.quickEnds + 1 : 0;
        if (this.quickEnds < 5) { this.startRecognition(); return; }
        this.set({ mode: 'off', listening: false, interim: '', error: 'Dictation keeps stopping. Try again in a moment.' });
        return;
      }
      if (this.state.mode === 'hold') {
        // The engine stopped while Alt is still held; stay quiet until the next hold.
        this.set({ mode: 'off', listening: false, interim: '' });
        return;
      }
      this.set({ interim: '' });
    };
    this.rec = rec;
    this.startedAt = this.now();
    try {
      rec.start();
    } catch {
      this.rec = null;
      this.set({ mode: 'off', listening: false, error: 'Dictation could not start in this browser.' });
    }
  }

  private detachRec(rec: RecognitionLike, abort: boolean): void {
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    if (abort) { try { rec.abort(); } catch { /* ignore */ } }
    if (this.rec === rec) this.rec = null;
  }

  private handleResult(ev: RecognitionResultEvent): void {
    let interim = '';
    const results = ev.results;
    for (let i = ev.resultIndex ?? 0; i < results.length; i++) {
      const r = results[i];
      const alt = r?.[0];
      if (!alt) continue;
      if (r.isFinal) this.insert(alt.transcript);
      else interim += alt.transcript;
    }
    if (interim !== this.state.interim) this.set({ interim: this.state.listening ? interim.trim() : '' });
  }

  /** Insert recognised words at the cursor as plain text, with sensible spacing. */
  insert(raw: string): void {
    const editor = this.getEditor();
    if (!editor || editor.isDestroyed) return;
    let text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const { $from, $to } = editor.state.selection;
    const parent = $from.parent;
    const before = parent.isTextblock ? parent.textBetween(0, $from.parentOffset, undefined, '\ufffc') : '';
    const after = $to.parent.isTextblock ? $to.parent.textBetween($to.parentOffset, $to.parent.content.size, undefined, '\ufffc') : '';
    const atStart = before.trim() === '';
    if (atStart || /[.!?]["')\]]?\s*$/.test(before)) text = text.charAt(0).toLocaleUpperCase() + text.slice(1);
    if (!atStart && !/\s$/.test(before) && !/^[.,!?;:]/.test(text)) text = ' ' + text;
    if (after && /^[\p{L}\p{N}]/u.test(after)) text += ' ';
    editor.chain().focus().insertContent({ type: 'text', text }).run();
  }

  /** Dictate into the editor only; never steal keys from another text field. */
  private focusAllowsDictation(): boolean {
    if (typeof document === 'undefined') return true;
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return true;
    const editor = this.getEditor();
    const dom = editor && !editor.isDestroyed ? (editor.view?.dom as HTMLElement | undefined) : undefined;
    if (dom && (dom === el || dom.contains(el))) return true;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return false;
    return true;
  }

  private clearHold(): void {
    if (this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
  }

  private set(p: Partial<DictationState>): void {
    this.state = { ...this.state, ...p };
    this.onChange(this.state);
  }
}
