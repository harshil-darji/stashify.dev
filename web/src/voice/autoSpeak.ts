// OWNER: S18 voice. Auto-speak new AI notes (prefs.autoSpeak + the note's Voice toggle).
// Watches noteSession for threads that appear after the note opened (origin read/answer) and
// speaks the AI's first message once it stops changing (streams settle). speakText dedupes,
// so a direct speakText call from the read-along loop never doubles up with this watcher.
import { useEffect } from 'react';
import { noteSession, type NoteSessionState } from '../state/noteSession';
import type { Thought } from '../../../shared/types';
import { autoSpeakEnabled, speakText } from './speak';

const AUTO_ORIGINS = new Set<Thought['origin']>(['read', 'answer']);
export const AUTO_SPEAK_SETTLE_MS = 600;
/** Allowance for server/browser clock differences when telling new threads from loaded ones. */
const CLOCK_SLACK_MS = 5000;

function firstAiText(t: Thought): string {
  return t.messages.find((m) => m.author === 'ai' && m.text.trim())?.text ?? '';
}

/** Start watching; returns a stop function. Exported for tests. */
export function watchAutoSpeak(store = noteSession, settleMs = AUTO_SPEAK_SETTLE_MS, now: () => number = Date.now): () => void {
  let noteId: string | null = store.get().noteId;
  // Threads loaded with the note (created before it opened) are history, not new notes.
  let openedAt = now();
  let known = new Set(store.get().thoughts.map((t) => t.id));
  const spoken = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastText = new Map<string, string>();

  const reset = (s: NoteSessionState) => {
    noteId = s.noteId;
    openedAt = now();
    known = new Set(s.thoughts.map((t) => t.id));
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    lastText.clear();
    spoken.clear();
  };

  const onChange = () => {
    const s = store.get();
    if (s.noteId !== noteId) { reset(s); return; }
    for (const t of s.thoughts) {
      if (known.has(t.id) || spoken.has(t.id)) continue;
      if (!AUTO_ORIGINS.has(t.origin) || t.status !== 'open' || t.createdAt < openedAt - CLOCK_SLACK_MS) { known.add(t.id); continue; }
      const text = firstAiText(t);
      if (!text || lastText.get(t.id) === text) continue;
      lastText.set(t.id, text);
      const prev = timers.get(t.id);
      if (prev) clearTimeout(prev);
      timers.set(t.id, setTimeout(() => {
        timers.delete(t.id);
        const now = store.get();
        const cur = now.thoughts.find((x) => x.id === t.id);
        if (!cur || now.noteId !== noteId || cur.status !== 'open') return;
        spoken.add(t.id);
        if (autoSpeakEnabled()) void speakText(firstAiText(cur), { queue: true });
      }, settleMs));
    }
  };

  const unsub = store.subscribe(onChange);
  return () => {
    unsub();
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
  };
}

/** Mounted by VoiceHint, which NotePage always renders. */
export function useAutoSpeak(): void {
  useEffect(() => watchAutoSpeak(), []);
}
