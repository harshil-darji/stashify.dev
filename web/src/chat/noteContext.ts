// OWNER: S11 side-chat. What the chat sends about the open note: its text, title, the
// paragraph at the cursor (`near`), images next to it, and the sentence to pin an answer to.
import type { Editor } from '@tiptap/react';
import { docBlocks, docText } from '../editor/docText';
import { imageIdsAround, noteTitle, selectionQuote, userTimeZone, type SelectionQuote } from '../ai/context';
import { noteSession } from '../state/noteSession';

export interface ChatNoteContext {
  noteText: string;
  title: string;
  near?: string;
  imageIds?: string[];
  timeZone?: string;
}

const NEAR_MAX = 4000;

/** The textblock the caret is in (or the last one before it). */
function blockAtCaret(editor: Editor) {
  const blocks = docBlocks(editor);
  if (!blocks.length) return null;
  const at = editor.state.selection.from;
  let hit = blocks[0];
  for (const b of blocks) {
    if (b.pos <= at) hit = b;
    else break;
  }
  return hit;
}

export function chatNoteContext(editor: Editor | null = noteSession.get().editor): ChatNoteContext {
  const timeZone = userTimeZone();
  if (!editor || editor.isDestroyed) {
    return { noteText: '', title: noteSession.get().meta?.title ?? '', timeZone };
  }
  let near: string | undefined;
  let imageIds: string[] | undefined;
  try {
    const b = blockAtCaret(editor);
    if (b?.text.trim()) near = b.text.slice(0, NEAR_MAX);
    if (b) {
      const ids = imageIdsAround(editor, [b.pos]);
      if (ids.length) imageIds = ids;
    }
  } catch {
    /* the editor may be mid-update; the note text is enough */
  }
  return { noteText: docText(editor), title: noteTitle(editor), near, imageIds, timeZone };
}

/** The selection, or the sentence at the caret: where a pinned answer is anchored. */
export function pinTarget(editor: Editor | null = noteSession.get().editor): SelectionQuote | null {
  if (!editor || editor.isDestroyed) return null;
  try {
    return selectionQuote(editor, true);
  } catch {
    return null;
  }
}
