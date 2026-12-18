// OWNER: S11 side-chat. Chat history storage. Every query is scoped by user_id AND note_id.
import type { Ctx } from '../../lib/http';
import { parseJson } from '../../db/index';
import { newId } from '../../lib/ids';
import type { ChatMessage, Source, ToolResult } from '../../../shared/types';
import type { ToolApproval } from '../../../shared/connectors';

interface ChatRow {
  id: string; note_id: string; user_id: string; author: 'user' | 'ai'; text: string; svg: string | null;
  sources_json: string; tool_results_json: string; approvals_json?: string | null; created_at: number;
}

/** A pending approval past its deadline reads as expired, whether or not anything marked it yet. */
function liveApprovals(json: string | null | undefined, now: number): ToolApproval[] {
  return parseJson<ToolApproval[]>(json ?? '[]', []).map((a) => (a.status === 'pending' && a.expiresAt <= now ? { ...a, status: 'expired' as const } : a));
}

/** `approvals` is omitted when empty, so messages without app calls look exactly as before. */
function withApprovals(m: ChatMessage, approvals: ToolApproval[] | undefined): ChatMessage {
  if (approvals?.length) m.approvals = approvals;
  return m;
}

const toMessage = (r: ChatRow, now: number): ChatMessage => withApprovals({
  id: r.id,
  noteId: r.note_id,
  author: r.author,
  text: r.text,
  svg: r.svg,
  sources: parseJson<Source[]>(r.sources_json, []),
  toolResults: parseJson<ToolResult[]>(r.tool_results_json, []),
  createdAt: r.created_at,
}, liveApprovals(r.approvals_json, now));

/** Oldest first. `limit` keeps the most recent N (still returned oldest first). */
export function listChat(ctx: Ctx, userId: string, noteId: string, limit?: number): ChatMessage[] {
  if (limit !== undefined) {
    const rows = ctx.db
      .prepare('SELECT * FROM chat_messages WHERE user_id = ? AND note_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(userId, noteId, limit) as unknown as ChatRow[];
    return rows.reverse().map((r) => toMessage(r, ctx.now()));
  }
  const rows = ctx.db
    .prepare('SELECT * FROM chat_messages WHERE user_id = ? AND note_id = ? ORDER BY created_at, rowid')
    .all(userId, noteId) as unknown as ChatRow[];
  return rows.map((r) => toMessage(r, ctx.now()));
}

export function getChatMessage(ctx: Ctx, userId: string, noteId: string, id: string): ChatMessage | null {
  const row = ctx.db
    .prepare('SELECT * FROM chat_messages WHERE id = ? AND user_id = ? AND note_id = ?')
    .get(id, userId, noteId) as ChatRow | undefined;
  return row ? toMessage(row, ctx.now()) : null;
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
  approvals?: ToolApproval[];
}

export function insertChatMessage(ctx: Ctx, userId: string, m: NewChatMessage): ChatMessage {
  const id = m.id ?? newId();
  // Keep insertion order stable even when two messages land in the same millisecond.
  const last = ctx.db
    .prepare('SELECT MAX(created_at) AS t FROM chat_messages WHERE user_id = ? AND note_id = ?')
    .get(userId, m.noteId) as { t: number | null } | undefined;
  const now = Math.max(ctx.now(), (last?.t ?? 0) + 1);
  ctx.db.prepare(
    `INSERT INTO chat_messages (id, note_id, user_id, author, text, svg, sources_json, tool_results_json, approvals_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, m.noteId, userId, m.author, m.text, m.svg ?? null, JSON.stringify(m.sources ?? []), JSON.stringify(m.toolResults ?? []),
    JSON.stringify(m.approvals ?? []), now,
  );
  return withApprovals({
    id, noteId: m.noteId, author: m.author, text: m.text, svg: m.svg ?? null,
    sources: m.sources ?? [], toolResults: m.toolResults ?? [], createdAt: now,
  }, m.approvals);
}

export interface ChatMessageUpdate {
  text: string;
  sources: Source[];
  toolResults: ToolResult[];
  approvals: ToolApproval[];
}

/** Rewrites an AI message in place (a turn that resumed after an approval). Null when it isn't the user's. */
export function updateChatMessage(ctx: Ctx, userId: string, noteId: string, id: string, u: ChatMessageUpdate): ChatMessage | null {
  const r = ctx.db.prepare(
    `UPDATE chat_messages SET text = ?, sources_json = ?, tool_results_json = ?, approvals_json = ?
     WHERE id = ? AND user_id = ? AND note_id = ?`,
  ).run(u.text, JSON.stringify(u.sources), JSON.stringify(u.toolResults), JSON.stringify(u.approvals), id, userId, noteId);
  if (!Number(r.changes)) return null;
  return getChatMessage(ctx, userId, noteId, id);
}

/** Sets the status of some approvals on a message (e.g. expired), leaving the rest as they are. */
export function setMessageApprovalStatus(ctx: Ctx, userId: string, messageId: string, callIds: Set<string>, status: ToolApproval['status']): void {
  const row = ctx.db.prepare('SELECT approvals_json FROM chat_messages WHERE id = ? AND user_id = ?').get(messageId, userId) as { approvals_json: string } | undefined;
  if (!row) return;
  const list = parseJson<ToolApproval[]>(row.approvals_json, []);
  let changed = false;
  const next = list.map((a) => {
    if (!callIds.has(a.callId) || a.status === status) return a;
    changed = true;
    return { ...a, status };
  });
  if (changed) ctx.db.prepare('UPDATE chat_messages SET approvals_json = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(next), messageId, userId);
}

export function clearChat(ctx: Ctx, userId: string, noteId: string): number {
  const r = ctx.db.prepare('DELETE FROM chat_messages WHERE user_id = ? AND note_id = ?').run(userId, noteId);
  return Number(r.changes);
}
