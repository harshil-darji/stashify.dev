// OWNER: S03 notes-sync. Shared write helpers: FTS index, folders, base64, title clean-up, limits.
import type { Ctx } from '../lib/http';
import { HttpError, badRequest, notFound } from '../lib/http';
import { newId } from '../lib/ids';
import type { Folder } from '../../shared/types';

/** Largest stored Yjs state (and largest accepted update). */
export const MAX_DOC_BYTES = 5 * 1024 * 1024;
export const MAX_TITLE_CHARS = 300;
export const MAX_FOLDER_NAME = 80;
export const MAX_GOAL_CHARS = 1000;
export const MAX_MARKDOWN_CHARS = 2_000_000;

export const tooLarge = () =>
  new HttpError(413, 'too_large', 'This note is too large to save to the server. It is kept on this device.');

export const toB64 = (u: Uint8Array): string => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');

/** Strict-ish base64 decode: rejects anything that isn't base64. */
export function fromB64(s: unknown, field: string): Uint8Array {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 === 1) throw badRequest(`${field} must be base64.`);
  const b = Buffer.from(s, 'base64');
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

/** One-line title as stored in notes.title (the Y.Text may hold anything the writer typed). */
export const cleanTitle = (t: string): string => t.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);

// ---------- FTS ----------

export function indexNote(ctx: Ctx, noteId: string, userId: string, title: string, body: string): void {
  ctx.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
  ctx.db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(noteId, userId, title, body);
}

export function unindexNote(ctx: Ctx, noteId: string): void {
  ctx.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
}

// ---------- folders ----------

interface FolderRow { id: string; user_id: string; name: string; sort_order: number; created_at: number }

export const rowToFolder = (r: FolderRow): Folder => ({ id: r.id, name: r.name, sortOrder: r.sort_order, createdAt: r.created_at });

export function getOwnedFolder(ctx: Ctx, userId: string, folderId: string): FolderRow {
  const row = ctx.db.prepare('SELECT * FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId) as FolderRow | undefined;
  if (!row) throw notFound('Folder not found.');
  return row;
}

export function cleanFolderName(name: unknown): string {
  if (typeof name !== 'string') throw badRequest('A folder needs a name.');
  const n = name.replace(/\s+/g, ' ').trim();
  if (!n) throw badRequest('A folder needs a name.');
  if (n.length > MAX_FOLDER_NAME) throw badRequest(`Folder names are at most ${MAX_FOLDER_NAME} characters.`);
  if (n.includes('/')) throw badRequest('Folder names cannot contain "/".');
  return n;
}

export function findFolderByName(ctx: Ctx, userId: string, name: string): FolderRow | undefined {
  return ctx.db.prepare('SELECT * FROM folders WHERE user_id = ? AND name = ? COLLATE NOCASE ORDER BY created_at LIMIT 1').get(userId, name) as FolderRow | undefined;
}

export function insertFolder(ctx: Ctx, userId: string, name: string): FolderRow {
  const max = ctx.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM folders WHERE user_id = ?').get(userId) as { m: number };
  const row: FolderRow = { id: newId(), user_id: userId, name, sort_order: Number(max.m) + 1, created_at: ctx.now() };
  ctx.db.prepare('INSERT INTO folders (id, user_id, name, sort_order, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(row.id, row.user_id, row.name, row.sort_order, row.created_at);
  return row;
}

/** Existing folder with this name (case-insensitive), or a new one. */
export function ensureFolder(ctx: Ctx, userId: string, rawName: string): FolderRow {
  const name = cleanFolderName(rawName);
  return findFolderByName(ctx, userId, name) ?? insertFolder(ctx, userId, name);
}
