// OWNER: S08 readalong-client. Frozen exports: user-initiated AI actions used by the selection
// toolbar (S06), keyboard shortcuts and threads (S09). Each updates noteSession and handles
// limit/unavailable errors by setting noteSession.aiNotice (never blocking the editor).
import type { Editor } from '@tiptap/react';

/** "Look at this" (no message) or "Ask…" (with message) about the current selection. */
export async function askAboutSelection(_editor: Editor, _message?: string): Promise<void> {
  // TODO(S08)
}

/** "Sketch it": visualize the selection, then call draw. */
export async function visualizeSelection(_editor: Editor, _message?: string): Promise<void> {
  // TODO(S08)
}

/** Reply in a thread (streams), follows up with draw when the model asks for it. */
export async function replyInThread(_thoughtId: string, _message: string): Promise<void> {
  // TODO(S08)
}
