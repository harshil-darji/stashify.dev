// OWNER: S03 notes-sync. Frozen exports used by S05, S11, S16, S17, S19.
import type { Ctx } from '../lib/http';
import { notFound } from '../lib/http';
import { bool, parseJson } from '../db/index';
import type { Block, NoteMeta } from '../../shared/types';

export interface NoteRow {
  id: string; user_id: string; folder_id: string | null; title: string; ydoc: Uint8Array | null;
  body_text: string; blocks_json: string; revision: number; read_mode: 'auto' | 'ask'; goal: string;
  persona_id: string | null; web_enabled: number; voice_enabled: number; cowriter: number; is_welcome: number;
  created_at: number; updated_at: number; deleted_at: number | null;
}

export function rowToNoteMeta(r: NoteRow): NoteMeta {
  return {
    id: r.id, folderId: r.folder_id, title: r.title, readMode: r.read_mode, goal: r.goal,
    personaId: r.persona_id, webEnabled: bool(r.web_enabled), voiceEnabled: bool(r.voice_enabled),
    cowriter: bool(r.cowriter),
    isWelcome: bool(r.is_welcome), revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function noteBlocks(r: NoteRow): Block[] {
  return parseJson<Block[]>(r.blocks_json, []);
}

/** The user's (non-deleted) note, or throws 404. Never reveals other users' notes. */
export function getOwnedNote(ctx: Ctx, userId: string, noteId: string): NoteRow {
  const row = ctx.db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(noteId, userId) as NoteRow | undefined;
  if (!row) throw notFound('Note not found.');
  return row;
}
