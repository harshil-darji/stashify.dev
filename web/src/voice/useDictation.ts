// OWNER: S18 voice. Hold Alt to dictate into the editor at the cursor; double-tap Alt for
// hands-free until tapped again. Uses SpeechRecognition (webkit prefix); no-op if missing.
// Frozen: useDictation(editor, enabled) -> { listening, supported } (extra fields are additions).
import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  DictationController,
  dictationStore,
  initialDictationState,
  isDictationSupported,
  type DictationMode,
  type DictationState,
} from './dictation';

let active: DictationController | null = null;

/** Start/stop hands-free dictation from a button (VoiceHint's mic). No-op when inactive. */
export function toggleHandsFree(): void {
  active?.toggleHandsFree();
}

/** Stop any dictation now (e.g. when leaving the page). */
export function stopDictation(): void {
  active?.stop();
}

export function useDictation(
  editor: Editor | null,
  enabled: boolean,
): { listening: boolean; supported: boolean; mode: DictationMode; interim: string; error: string | null } {
  const [supported] = useState(isDictationSupported);
  const [state, setState] = useState<DictationState>(initialDictationState);

  useEffect(() => {
    if (!enabled || !supported || !editor) return;
    const c = new DictationController(
      () => (editor.isDestroyed ? null : editor),
      (s) => {
        setState(s);
        dictationStore.set(s);
      },
    );
    active = c;
    const detach = c.attach(window);
    return () => {
      detach();
      c.destroy();
      if (active === c) active = null;
      dictationStore.set({ ...initialDictationState });
      setState(initialDictationState);
    };
  }, [editor, enabled, supported]);

  return { listening: state.listening, supported, mode: state.mode, interim: state.interim, error: state.error };
}
