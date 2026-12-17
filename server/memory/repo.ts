// OWNER: S14 settings-memory. Frozen exports used by S05 prompts and S11 chat.
import type { Ctx } from '../lib/http';
import { newId } from '../lib/ids';
import type { Memory } from '../../shared/types';

interface Row { id: string; text: string; source: 'user' | 'chat'; created_at: number; updated_at: number }
const toMemory = (r: Row): Memory => ({ id: r.id, text: r.text, source: r.source, createdAt: r.created_at, updatedAt: r.updated_at });

export function listMemories(ctx: Ctx, userId: string): Memory[] {
  return (ctx.db.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at').all(userId) as unknown as Row[]).map(toMemory);
}

export function addMemory(ctx: Ctx, userId: string, text: string, source: Memory['source']): Memory {
  const id = newId();
  const now = ctx.now();
  const clean = text.trim().slice(0, 1000);
  ctx.db.prepare('INSERT INTO memories (id, user_id, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, clean, source, now, now);
  return { id, text: clean, source, createdAt: now, updatedAt: now };
}
