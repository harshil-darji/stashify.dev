// OWNER: S14 settings-memory. Frozen exports used by S05 prompts and S11 chat:
// listMemories, addMemory. Everything is scoped by user_id; another user's id behaves as missing.
import type { Ctx } from '../lib/http';
import { HttpError, badRequest } from '../lib/http';
import { newId } from '../lib/ids';
import type { Memory } from '../../shared/types';

import { MEMORY_MAX_CHARS, MEMORY_MAX_ITEMS } from './limits';

export { MEMORY_MAX_CHARS, MEMORY_MAX_ITEMS };

interface Row { id: string; text: string; source: 'user' | 'chat'; created_at: number; updated_at: number }
const toMemory = (r: Row): Memory => ({ id: r.id, text: r.text, source: r.source, createdAt: r.created_at, updatedAt: r.updated_at });

/** Collapse whitespace runs inside a line, keep line breaks, trim. */
export function cleanMemoryText(text: unknown): string {
  if (typeof text !== 'string') throw badRequest('Write something to remember.');
  const clean = text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[\t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) throw badRequest('Write something to remember.');
  if (clean.length > MEMORY_MAX_CHARS) throw badRequest(`Keep it under ${MEMORY_MAX_CHARS} characters.`);
  return clean;
}

const sameText = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Oldest first: the order the person added them, and the order the AI reads them. */
export function listMemories(ctx: Ctx, userId: string): Memory[] {
  return (ctx.db.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at, rowid').all(userId) as unknown as Row[]).map(toMemory);
}

export function getMemory(ctx: Ctx, userId: string, id: string): Memory | null {
  const r = ctx.db.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?').get(id, userId) as Row | undefined;
  return r ? toMemory(r) : null;
}

/**
 * Add one item. Throws 400 for empty or over-long text, 409 `memory_full` at the item cap.
 * Adding text that is already saved (case-insensitive) returns the existing item instead of a
 * duplicate, so a repeated "remember …" in chat doesn't pile up copies.
 */
export function addMemory(ctx: Ctx, userId: string, text: string, source: Memory['source']): Memory {
  const clean = cleanMemoryText(text);
  const existing = listMemories(ctx, userId);
  const dup = existing.find((m) => sameText(m.text, clean));
  if (dup) return dup;
  if (existing.length >= MEMORY_MAX_ITEMS) {
    throw new HttpError(409, 'memory_full', `About you holds up to ${MEMORY_MAX_ITEMS} items. Remove one to add another.`);
  }
  const id = newId();
  const now = ctx.now();
  ctx.db.prepare('INSERT INTO memories (id, user_id, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, clean, source, now, now);
  return { id, text: clean, source, createdAt: now, updatedAt: now };
}

/** Edit the text. Keeps `source` (where it first came from). null when not this user's. */
export function updateMemory(ctx: Ctx, userId: string, id: string, text: string): Memory | null {
  if (!getMemory(ctx, userId, id)) return null;
  const clean = cleanMemoryText(text);
  const now = ctx.now();
  const res = ctx.db.prepare('UPDATE memories SET text = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(clean, now, id, userId);
  if (Number(res.changes) === 0) return null;
  return getMemory(ctx, userId, id);
}

/** true when a row of this user's was removed. */
export function deleteMemory(ctx: Ctx, userId: string, id: string): boolean {
  const res = ctx.db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(id, userId);
  return Number(res.changes) > 0;
}
