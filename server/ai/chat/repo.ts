// OWNER: S11 side-chat. Chat history storage. Every query is scoped by user_id AND note_id.
import type { Ctx } from '../../lib/http';
import { parseJson } from '../../db/index';
import { newId } from '../../lib/ids';
import type { ChatMessage, Source, ToolResult } from '../../../shared/types';

interface ChatRow {
  id: string; note_id: string; user_id: string; author: 'user' | 'ai'; text: string; svg: string | null;
  sources_json: string; tool_results_json: string; created_at: number;
}

const toMessage = (r: ChatRow): ChatMessage => ({
  id: r.id,
  noteId: r.note_id,
  author: r.author,
  text: r.text,
  svg: r.svg,
  sources: parseJson<Source[]>(r.sources_json, []),
  toolResults: parseJson<ToolResult[]>(r.tool_results_json, []),
  createdAt: r.created_at,
});

/** Oldest first. `limit` keeps the most recent N (still returned oldest first). */
export function listChat(ctx: Ctx, userId: string, noteId: string, limit?: number): ChatMessage[] {
  if (limit !== undefined) {
    const rows = ctx.db
      .prepare('SELECT * FROM chat_messages WHERE user_id = ? AND note_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(userId, noteId, limit) as unknown as ChatRow[];
    return rows.reverse().map(toMessage);
  }
  const rows = ctx.db
    .prepare('SELECT * FROM chat_messages WHERE user_id = ? AND note_id = ? ORDER BY created_at, rowid')
    .all(userId, noteId) as unknown as ChatRow[];
  return rows.map(toMessage);
}

export function getChatMessage(ctx: Ctx, userId: string, noteId: string, id: string): ChatMessage | null {
  const row = ctx.db
    .prepare('SELECT * FROM chat_messages WHERE id = ? AND user_id = ? AND note_id = ?')
    .get(id, userId, noteId) as ChatRow | undefined;
  return row ? toMessage(row) : null;
}

/** True if a message with this id exists anywhere (any user): client ids must not collide. */
export function chatIdTaken(ctx: Ctx, id: string): boolean {
  return !!ctx.db.prepare('SELECT 1 FROM chat_messages WHERE id = ?').get(id);
}

export interface NewChatMessage {
  id?: string;
  noteId: string;
  author: 'user' | 'ai';
  text: string;
  svg?: string | null;
  sources?: Source[];
  toolResults?: ToolResult[];
}

export function insertChatMessage(ctx: Ctx, userId: string, m: NewChatMessage): ChatMessage {
  const id = m.id ?? newId();
  // Keep insertion order stable even when two messages land in the same millisecond.
  const last = ctx.db
    .prepare('SELECT MAX(created_at) AS t FROM chat_messages WHERE user_id = ? AND note_id = ?')
    .get(userId, m.noteId) as { t: number | null } | undefined;
  const now = Math.max(ctx.now(), (last?.t ?? 0) + 1);
  ctx.db.prepare(
    `INSERT INTO chat_messages (id, note_id, user_id, author, text, svg, sources_json, tool_results_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, m.noteId, userId, m.author, m.text, m.svg ?? null, JSON.stringify(m.sources ?? []), JSON.stringify(m.toolResults ?? []), now);
  return {
    id, noteId: m.noteId, author: m.author, text: m.text, svg: m.svg ?? null,
    sources: m.sources ?? [], toolResults: m.toolResults ?? [], createdAt: now,
  };
}

export function clearChat(ctx: Ctx, userId: string, noteId: string): number {
  const r = ctx.db.prepare('DELETE FROM chat_messages WHERE user_id = ? AND note_id = ?').run(userId, noteId);
  return Number(r.changes);
}
