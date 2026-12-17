// OWNER: S05 ai-tasks. Entry point for POST /api/ai: validate, check, dispatch.
import type { AiRequest } from '../../../shared/ai';
import type { User } from '../../../shared/types';
import type { Ctx } from '../../lib/http';
import { getOwnedNote } from '../../notes/access';
import { assertUnderLimit } from '../usage';
import { makeEnv, requireProvider, type StreamSink, type TaskEnv, type TaskResponse } from './common';
import { parseAiRequest } from './schema';
import { runRead } from './read';
import { runThreadTask, type TaskOpts } from './thread';
import { runReply, storeReplyMessage } from './reply';
import { runDraw } from './draw';

export type { TaskResponse, StreamSink } from './common';
export { parseAiRequest } from './schema';

/** Tasks that may stream their text over SSE. */
export const STREAMABLE_TASKS = new Set<AiRequest['task']>(['ask', 'answer', 'reply']);

export interface PreparedTask {
  req: AiRequest;
  env: TaskEnv;
}

/**
 * Everything that can fail with a plain HTTP status happens here, before any streaming:
 * 400 bad body, 404 note/thread, 429 limit, 503 no AI. A reply's message is saved first,
 * so the writer's words survive a limit or an outage.
 */
export function prepareAiTask(ctx: Ctx, user: User, body: unknown, signal?: AbortSignal): PreparedTask {
  const req = parseAiRequest(body);
  const note = getOwnedNote(ctx, user.id, req.noteId);
  if (req.task === 'reply') storeReplyMessage(ctx, user.id, note.id, req);
  assertUnderLimit(ctx, user.id);
  const provider = requireProvider(ctx, user.id);
  return { req, env: makeEnv(ctx, user, note, provider, req, signal) };
}

export async function executeAiTask(p: PreparedTask, opts: TaskOpts = {}): Promise<TaskResponse> {
  const { req, env } = p;
  switch (req.task) {
    case 'read': return runRead(env, req);
    case 'ask':
    case 'answer':
    case 'visualize': return runThreadTask(env, req, opts);
    case 'reply': return runReply(env, req, opts);
    case 'draw': return runDraw(env, req, opts);
  }
}

/** One-shot helper (tests, scripts): prepare and run without streaming. */
export async function runAiTask(ctx: Ctx, user: User, body: unknown, opts: TaskOpts & { signal?: AbortSignal } = {}): Promise<TaskResponse> {
  return executeAiTask(prepareAiTask(ctx, user, body, opts.signal), opts);
}
