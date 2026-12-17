// OWNER: S18 voice. Hold Alt to dictate into the editor at the cursor; double-tap Alt for
// hands-free until tapped again. Uses SpeechRecognition (webkit prefix); no-op if missing.
import type { Editor } from '@tiptap/react';

export function useDictation(_editor: Editor | null, _enabled: boolean): { listening: boolean; supported: boolean } {
  return { listening: false, supported: false }; // TODO(S18)
}
