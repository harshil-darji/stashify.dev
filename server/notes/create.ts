// OWNER: S03 notes-sync. Frozen exports: createNote, markdownToState.
// Used by: POST /api/notes (S03), duplicate (S03), "make a note" from a thread (S05), welcome (S19).
import * as Y from 'yjs';
import type { Ctx } from '../lib/http';
import { HttpError, badRequest } from '../lib/http';
import { isValidId, newId } from '../lib/ids';
import { getPrefs } from '../settings/prefs';
import type { NoteRow } from './access';
import type { ReadMode } from '../../shared/types';
import { writeMarkdown } from './markdown';
import { deriveFromDoc } from './ytext';
import {
  MAX_DOC_BYTES, MAX_GOAL_CHARS, MAX_MARKDOWN_CHARS, MAX_TITLE_CHARS, cleanTitle, getOwnedFolder, indexNote, tooLarge,
} from './store';

export interface CreateNoteInput {
  id?: string;
  title?: string;
  folderId?: string | null;
  /** Initial body as Markdown (headings, lists, task lists, quotes, code, tables, $math$). */
  markdown?: string;
  readMode?: ReadMode;
  goal?: string;
  isWelcome?: boolean;
  /** S03 addition: start from this exact Yjs state instead of title + markdown (duplicate). */
  state?: Uint8Array;
  /** S03 addition: copy these meta fields (duplicate). Defaults come from the user's prefs. */
  personaId?: string | null;
  webEnabled?: boolean;
  voiceEnabled?: boolean;
  cowriter?: boolean;
}

/**
 * Build a Yjs state (Y.encodeStateAsUpdate) whose XmlFragment matches what Tiptap would
 * produce for this Markdown (node names = Tiptap node type names, every textblock gets a
 * fresh blockId attribute) and whose Y.Text "title" holds the title.
 */
export function markdownToState(title: string, markdown: string): Uint8Array {
  const doc = new Y.Doc();
  try {
    writeMarkdown(doc, title ?? '', markdown ?? '');
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** Insert a note for userId (defaults from the user's prefs), index it, return the row. */
export function createNote(ctx: Ctx, userId: string, input: CreateNoteInput): NoteRow {
  const title = typeof input.title === 'string' ? input.title : '';
  if (title.length > MAX_TITLE_CHARS) throw badRequest(`Titles are at most ${MAX_TITLE_CHARS} characters.`);
  const markdown = typeof input.markdown === 'string' ? input.markdown : '';
  if (markdown.length > MAX_MARKDOWN_CHARS) throw tooLarge();
  const goal = typeof input.goal === 'string' ? input.goal.slice(0, MAX_GOAL_CHARS) : '';

  let id = newId();
  if (input.id !== undefined && input.id !== null) {
    if (!isValidId(input.id)) throw badRequest('That note id is not valid.');
    id = input.id;
    const existing = ctx.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
    if (existing) {
      // Idempotent retry of an offline-created note: hand back the same note.
      if (existing.user_id === userId && existing.deleted_at === null) return existing;
      throw new HttpError(409, 'id_taken', 'That note id is already in use.');
    }
  }

  const folderId = input.folderId ? getOwnedFolder(ctx, userId, input.folderId).id : null;
  const prefs = getPrefs(ctx, userId);
  const readMode: ReadMode = input.readMode === 'ask' || input.readMode === 'auto' ? input.readMode : prefs.defaultMode;
  const webEnabled = input.webEnabled ?? prefs.webDefault;

  const doc = new Y.Doc();
  let state: Uint8Array;
  let derived;
  try {
    if (input.state && input.state.byteLength > 0) Y.applyUpdate(doc, input.state);
    else writeMarkdown(doc, title, markdown);
    state = Y.encodeStateAsUpdate(doc);
    derived = deriveFromDoc(doc);
  } finally {
    doc.destroy();
  }
  if (state.byteLength > MAX_DOC_BYTES) throw tooLarge();

  const now = ctx.now();
  const storedTitle = cleanTitle(derived.title);
  ctx.db.prepare(
    `INSERT INTO notes (id, user_id, folder_id, title, ydoc, body_text, blocks_json, revision, read_mode, goal,
       persona_id, web_enabled, voice_enabled, cowriter, is_welcome, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, userId, folderId, storedTitle, state, derived.text, JSON.stringify(derived.blocks), readMode, goal,
    input.personaId ?? null, webEnabled ? 1 : 0, input.voiceEnabled ? 1 : 0, input.cowriter ? 1 : 0, input.isWelcome ? 1 : 0, now, now,
  );
  indexNote(ctx, id, userId, storedTitle, derived.text);
  return ctx.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow;
}
