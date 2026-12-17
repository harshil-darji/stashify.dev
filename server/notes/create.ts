// OWNER: S03 notes-sync. Frozen exports: createNote, markdownToState.
// Used by: POST /api/notes (S03), duplicate (S03), "make a note" from a thread (S05), welcome (S19).
import type { Ctx } from '../lib/http';
import type { NoteRow } from './access';
import type { ReadMode } from '../../shared/types';

export interface CreateNoteInput {
  id?: string;
  title?: string;
  folderId?: string | null;
  /** Initial body as Markdown (headings, lists, task lists, quotes, code, tables, $math$). */
  markdown?: string;
  readMode?: ReadMode;
  goal?: string;
  isWelcome?: boolean;
}

/**
 * Build a Yjs state (Y.encodeStateAsUpdate) whose XmlFragment matches what Tiptap would
 * produce for this Markdown (node names = Tiptap node type names, every textblock gets a
 * fresh blockId attribute) and whose Y.Text "title" holds the title.
 */
export function markdownToState(_title: string, _markdown: string): Uint8Array {
  // TODO(S03)
  return new Uint8Array();
}

/** Insert a note for userId (defaults from the user's prefs), index it, return the row. */
export function createNote(_ctx: Ctx, _userId: string, _input: CreateNoteInput): NoteRow {
  throw new Error('TODO(S03): createNote');
}
