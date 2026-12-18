// OWNER: Slice C. Storage for app tool calls made in the side chat (chat_tool_calls) and for
// turns paused on an approval (chat_pending_turns). An approval is bound to a hash of the exact
// arguments; the decision is single use, and what runs is always the stored copy of the
// arguments, never anything the client sends back.
import type { Ctx } from '../../lib/http';
import { HttpError, notFound } from '../../lib/http';
import { newId } from '../../lib/ids';
import { parseJson } from '../../db/index';
import { APPROVAL_TTL_MS, TOOL_RESULT_STORE_CHARS, type ApprovalStatus, type ToolApproval } from '../../../shared/connectors';
import type { ToolResult, Source } from '../../../shared/types';
import { argsHash, canonicalJson, type ChatToolBinding } from '../../connectors/contract';
import type { ChatMsg, TokenUsage } from '../provider/types';
import { setMessageApprovalStatus } from './repo';

export type CallStatus = 'auto' | 'pending' | 'approved' | 'denied' | 'expired' | 'done' | 'error';

export interface ToolCallRow {
  id: string;
  user_id: string;
  note_id: string;
  message_id: string;
  connection_id: string;
  connector_id: string;
  tool_name: string;
  exposed_name: string;
  args_json: string;
  args_hash: string;
  effect: 'read' | 'write' | 'destructive';
  reviewed: number;
  status: CallStatus;
  result_text: string | null;
  created_at: number;
  decided_at: number | null;
  expires_at: number;
}

/** One queued call from the model, not yet run. */
export interface QueuedCall { toolCallId: string; name: string; arguments: string }

/** The tool loop's running state (also what a paused turn stores). */
export interface LoopState {
  /** Model messages so far (stored with image parts replaced by '[image]'). */
  messages: ChatMsg[];
  /** Calls of the current round still to run. */
  queue: QueuedCall[];
  /** Model rounds run so far. */
  round: number;
  body: string;
  /** Characters of `body` the client has been shown. */
  shown: number;
  toolResults: ToolResult[];
  sources: Source[];
  sourceOffset: number;
  approvals: ToolApproval[];
  /** Tokens not yet recorded in usage. */
  usage: TokenUsage;
  /** The "can't use connected apps" line was already sent. */
  unsupportedNoted?: boolean;
}

/** Everything needed to carry on a paused turn after the writer decides. */
export interface PendingTurn extends LoopState {
  v: 1;
  noteId: string;
  messageId: string;
  userMessageId: string;
  userText: string;
  pausedCallId: string;
  pausedToolCallId: string;
  webOn: boolean;
}

export const DECLINED_TEXT = 'The writer declined this call. Do not retry it.';
export const EXPIRED_TEXT = 'This call expired before the writer decided. Do not retry it.';

const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n));

/** The arguments a model produced, as a plain object, or null when they aren't valid JSON. */
export function parseToolArgs(raw: string): Record<string, unknown> | null {
  const text = raw.trim() || '{}';
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function approvalFromRow(r: ToolCallRow, connectorName: string): ToolApproval {
  const status: ApprovalStatus = r.status === 'auto' ? 'done' : r.status;
  return {
    callId: r.id,
    connectionId: r.connection_id,
    connectorId: r.connector_id,
    connectorName,
    toolName: r.tool_name,
    effect: r.effect,
    reviewed: !!r.reviewed,
    argsJson: r.args_json,
    argsHash: r.args_hash,
    status,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  };
}

/** Inserts a call row. Auto calls start as 'auto'; calls that ask first start as 'pending'. */
export function insertToolCall(
  ctx: Ctx,
  o: { userId: string; noteId: string; messageId: string; binding: ChatToolBinding; args: Record<string, unknown>; status: 'auto' | 'pending' },
): ToolCallRow {
  const now = ctx.now();
  const row: ToolCallRow = {
    id: newId(),
    user_id: o.userId,
    note_id: o.noteId,
    message_id: o.messageId,
    connection_id: o.binding.connectionId,
    connector_id: o.binding.connectorId,
    tool_name: o.binding.toolName,
    exposed_name: o.binding.exposedName,
    args_json: canonicalJson(o.args),
    args_hash: argsHash(o.binding.connectionId, o.binding.toolName, o.args),
    effect: o.binding.effect,
    reviewed: o.binding.reviewed ? 1 : 0,
    status: o.status,
    result_text: null,
    created_at: now,
    decided_at: null,
    expires_at: now + APPROVAL_TTL_MS,
  };
  ctx.db.prepare(
    `INSERT INTO chat_tool_calls (id, user_id, note_id, message_id, connection_id, connector_id, tool_name, exposed_name,
       args_json, args_hash, effect, reviewed, status, result_text, created_at, decided_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id, row.user_id, row.note_id, row.message_id, row.connection_id, row.connector_id, row.tool_name, row.exposed_name,
    row.args_json, row.args_hash, row.effect, row.reviewed, row.status, null, row.created_at, null, row.expires_at,
  );
  return row;
}

/** Records how a call ended (done / error), with its result clipped for storage. */
export function finishToolCall(ctx: Ctx, id: string, status: 'done' | 'error', resultText: string): void {
  ctx.db.prepare('UPDATE chat_tool_calls SET status = ?, result_text = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?')
    .run(status, clip(resultText, TOOL_RESULT_STORE_CHARS), ctx.now(), id);
}

export function getToolCall(ctx: Ctx, id: string): ToolCallRow | null {
  return (ctx.db.prepare('SELECT * FROM chat_tool_calls WHERE id = ?').get(id) as ToolCallRow | undefined) ?? null;
}

// ---------- pending turns ----------

/** Image parts can't be stored usefully (and are large): the resumed turn sees '[image]'. */
function storableMessages(messages: ChatMsg[]): ChatMsg[] {
  return messages.map((m) => (typeof m.content === 'string'
    ? m
    : { ...m, content: m.content.map((p) => (p.type === 'text' ? p : { type: 'text' as const, text: '[image]' })) }));
}

export function savePendingTurn(ctx: Ctx, userId: string, turn: PendingTurn): void {
  const now = ctx.now();
  const state: PendingTurn = { ...turn, messages: storableMessages(turn.messages) };
  ctx.db.prepare(
    `INSERT INTO chat_pending_turns (message_id, user_id, note_id, state_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET state_json = excluded.state_json, created_at = excluded.created_at, expires_at = excluded.expires_at`,
  ).run(turn.messageId, userId, turn.noteId, JSON.stringify(state), now, now + APPROVAL_TTL_MS);
}

/** Loads and removes a paused turn (single use). Null when missing, someone else's or broken. */
export function takePendingTurn(ctx: Ctx, userId: string, messageId: string): PendingTurn | null {
  const row = ctx.db.prepare('SELECT state_json FROM chat_pending_turns WHERE message_id = ? AND user_id = ?')
    .get(messageId, userId) as { state_json: string } | undefined;
  if (!row) return null;
  ctx.db.prepare('DELETE FROM chat_pending_turns WHERE message_id = ? AND user_id = ?').run(messageId, userId);
  const state = parseJson<PendingTurn | null>(row.state_json, null);
  return state && state.v === 1 ? state : null;
}

// ---------- expiry ----------

/** Marks pending calls expired (rows and the approvals saved on their messages) and drops their turns. */
function expireRows(ctx: Ctx, userId: string, rows: Pick<ToolCallRow, 'id' | 'message_id'>[]): void {
  if (!rows.length) return;
  const now = ctx.now();
  const byMessage = new Map<string, Set<string>>();
  const mark = ctx.db.prepare("UPDATE chat_tool_calls SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'");
  for (const r of rows) {
    mark.run(now, r.id);
    if (!byMessage.has(r.message_id)) byMessage.set(r.message_id, new Set());
    byMessage.get(r.message_id)!.add(r.id);
  }
  for (const [messageId, ids] of byMessage) {
    setMessageApprovalStatus(ctx, userId, messageId, ids, 'expired');
    ctx.db.prepare('DELETE FROM chat_pending_turns WHERE message_id = ? AND user_id = ?').run(messageId, userId);
  }
}

/** A new message on the note supersedes any call still waiting there. */
export function expirePendingForNote(ctx: Ctx, userId: string, noteId: string): number {
  const rows = ctx.db.prepare("SELECT id, message_id FROM chat_tool_calls WHERE user_id = ? AND note_id = ? AND status = 'pending'")
    .all(userId, noteId) as unknown as Pick<ToolCallRow, 'id' | 'message_id'>[];
  expireRows(ctx, userId, rows);
  ctx.db.prepare('DELETE FROM chat_pending_turns WHERE user_id = ? AND note_id = ?').run(userId, noteId);
  return rows.length;
}

export function expireCall(ctx: Ctx, row: Pick<ToolCallRow, 'id' | 'message_id' | 'user_id'>): void {
  expireRows(ctx, row.user_id, [row]);
}

// ---------- deciding ----------

export interface DecisionInput { decision: 'approve' | 'deny'; argsHash: string }

/**
 * Checks and records a decision, before any stream opens. Throws the route's JSON errors:
 * 404 (not the user's, or not on this note), 409 args_changed, 409 already_decided,
 * 410 approval_expired. The transition is a single-use UPDATE, so two tabs can't both win.
 */
export function decideToolCall(ctx: Ctx, userId: string, noteId: string, callId: string, d: DecisionInput): ToolCallRow {
  const row = getToolCall(ctx, callId);
  if (!row || row.user_id !== userId || row.note_id !== noteId) throw notFound('That app request was not found.');
  if (row.args_hash !== d.argsHash) {
    throw new HttpError(409, 'args_changed', 'That request changed since it was shown. Nothing ran.');
  }
  if (row.status !== 'pending') throw new HttpError(409, 'already_decided', 'That request was already decided.');
  const now = ctx.now();
  if (row.expires_at <= now) {
    expireCall(ctx, row);
    throw new HttpError(410, 'approval_expired', 'That request expired. Ask again if you still want it.');
  }
  const status: CallStatus = d.decision === 'approve' ? 'approved' : 'denied';
  const r = ctx.db.prepare("UPDATE chat_tool_calls SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND expires_at > ?")
    .run(status, now, callId, now);
  if (!Number(r.changes)) throw new HttpError(409, 'already_decided', 'That request was already decided.');
  return { ...row, status, decided_at: now };
}
