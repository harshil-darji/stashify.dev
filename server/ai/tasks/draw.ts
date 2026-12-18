// OWNER: S05 ai-tasks. task=draw: the second step of a sketch; adds an AI message with `svg`.
import type { DrawRequest } from '../../../shared/ai';
import { notFound } from '../../lib/http';
import { addThoughtMessage, getThought } from '../../thoughts/repo';
import { normalizeDrawOutput } from '../validate';
import { threadLines } from '../prompts/sections';
import type { AiErrorDetail } from '../../../shared/aiError';
import { describeModelError, unreadableReplyDetail } from '../errorDetail';
import {
  buildMessages, callJson, errorViewer, noteContext, personaVersionById, record, usageNow, type TaskEnv, type TaskResponse,
} from './common';
import type { TaskOpts } from './thread';

/** What the thread shows when a drawing fails (never counted). */
export const DRAW_FAILED_TEXT = "I couldn't draw that one.";

export async function runDraw(env: TaskEnv, req: DrawRequest, opts: TaskOpts = {}): Promise<TaskResponse> {
  const thought = getThought(env.ctx, env.user.id, req.thoughtId);
  if (!thought || thought.noteId !== env.note.id) throw notFound('Thread not found.');
  const persona = personaVersionById(env.ctx, thought.personaVersionId) ?? env.persona;
  const tenv: TaskEnv = { ...env, persona };

  const lastUser = [...thought.messages].reverse().find((m) => m.author === 'user')?.text ?? '';
  const brief = (req.brief?.trim() || [thought.quote, lastUser].filter(Boolean).join(' — ')).slice(0, 1000);
  const ctxText = noteContext(req.noteText || env.note.body_text || thought.quote, thought.quote, `${thought.quote} ${brief}`);
  const messages = buildMessages(tenv, 'draw', false, {
    title: req.title || env.note.title, note: ctxText.note, excerpts: ctxText.excerpts,
    quote: thought.quote, thread: threadLines(thought), brief,
  });

  let out: { caption: string; svg: string } | null = null;
  let usage = { inputTokens: 0, outputTokens: 0 };
  let errorDetail: AiErrorDetail | undefined;
  try {
    const call = await callJson(tenv, messages, normalizeDrawOutput, { maxTokens: 6000, temperature: 0.3 });
    out = call.value;
    usage = call.usage;
    if (!out) errorDetail = unreadableReplyDetail(errorViewer(tenv));
  } catch (e) {
    // Provider failure: same calm message as an unusable drawing, and the reason for "Details".
    out = null;
    errorDetail = describeModelError(e, errorViewer(tenv));
  }
  if (out) {
    addThoughtMessage(env.ctx, env.user.id, { id: opts.aiMessageId, thoughtId: thought.id, author: 'ai', text: out.caption, svg: out.svg });
  } else {
    addThoughtMessage(env.ctx, env.user.id, { id: opts.aiMessageId, thoughtId: thought.id, author: 'ai', text: DRAW_FAILED_TEXT });
  }
  record(tenv, 'draw', out !== null, false, usage);
  const t = getThought(env.ctx, env.user.id, thought.id);
  return { requestId: req.requestId, said: true, thoughts: t ? [t] : [], usage: usageNow(env), ...(errorDetail ? { errorDetail } : {}) };
}
