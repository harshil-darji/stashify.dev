// OWNER: S05 ai-tasks. task=reply: the writer answered in a thread.
import type { ReplyRequest } from '../../../shared/ai';
import type { Thought } from '../../../shared/types';
import type { Ctx } from '../../lib/http';
import { HttpError, notFound } from '../../lib/http';
import { newId } from '../../lib/ids';
import { addThoughtMessage, getThought, updateThought } from '../../thoughts/repo';
import { normalizeReplyOutput } from '../validate';
import {
  buildMessages, callJson, guardProvider, maybeImages, maybeSearch, noteContext, personaVersionById, record, usageNow,
  webWanted, type TaskEnv, type TaskResponse,
} from './common';
import { threadLines } from '../prompts/sections';
import type { TaskOpts } from './thread';

/**
 * Save the writer's reply before anything else can fail (limit, AI down, model error):
 * their words are never lost. Idempotent on the client's messageId. A reply reopens a
 * resolved or dismissed thread.
 */
export function storeReplyMessage(ctx: Ctx, userId: string, noteId: string, req: Pick<ReplyRequest, 'thoughtId' | 'messageId' | 'message'>): Thought {
  const t = getThought(ctx, userId, req.thoughtId);
  if (!t || t.noteId !== noteId) throw notFound('Thread not found.');
  const row = ctx.db.prepare('SELECT thought_id, user_id FROM thought_messages WHERE id = ?').get(req.messageId) as
    | { thought_id: string; user_id: string }
    | undefined;
  if (row && (row.user_id !== userId || row.thought_id !== t.id)) throw new HttpError(400, 'bad_request', 'That message id is already in use.');
  if (!row) addThoughtMessage(ctx, userId, { id: req.messageId, thoughtId: t.id, author: 'user', text: req.message.trim() });
  if (t.status !== 'open') updateThought(ctx, userId, t.id, { status: 'open' });
  return getThought(ctx, userId, t.id)!;
}

export async function runReply(env: TaskEnv, req: ReplyRequest, opts: TaskOpts = {}): Promise<TaskResponse> {
  const thought = getThought(env.ctx, env.user.id, req.thoughtId);
  if (!thought || thought.noteId !== env.note.id) throw notFound('Thread not found.');
  // Keep the voice the thread started with.
  const persona = personaVersionById(env.ctx, thought.personaVersionId) ?? env.persona;
  const tenv: TaskEnv = { ...env, persona };

  const message = req.message.trim();
  const earlier = { ...thought, messages: thought.messages.filter((m) => m.id !== req.messageId) };
  const web = webWanted(tenv, req);
  const sources = await maybeSearch(tenv, req, message);
  const images = await maybeImages(tenv, req);
  const ctxText = noteContext(req.noteText || env.note.body_text || thought.quote, thought.quote, `${thought.quote} ${message}`);
  const messages = buildMessages(
    tenv, 'reply', sources.length > 0,
    {
      title: req.title || env.note.title, note: ctxText.note, excerpts: ctxText.excerpts,
      quote: thought.quote, thread: threadLines(earlier), message, web: sources,
    },
    images,
  );
  const call = await guardProvider(tenv, 'reply', web, () => callJson(tenv, messages, normalizeReplyOutput, { sink: opts.sink }));
  if (!call.value) {
    record(tenv, 'reply', false, web, call.usage);
    throw new HttpError(502, 'model_error', 'The AI could not answer just now. Try again in a moment.');
  }
  const out = call.value;
  addThoughtMessage(env.ctx, env.user.id, { id: opts.aiMessageId ?? newId(), thoughtId: thought.id, author: 'ai', text: out.text, sources });
  record(tenv, 'reply', true, web, call.usage);
  const drawing = out.draw || out.redraw;
  const t = getThought(env.ctx, env.user.id, thought.id);
  return {
    requestId: req.requestId,
    said: true,
    thoughts: t ? [t] : [],
    resolved: out.resolved,
    redraw: out.redraw,
    drawing,
    drawBrief: drawing ? (out.drawBrief ?? `${thought.quote} — ${message}`) : undefined,
    usage: usageNow(env),
  };
}
