// OWNER: S05 ai-tasks. task=ask | answer | visualize: one new thread with one AI message.
import type { AnswerRequest, AskRequest, VisualizeRequest } from '../../../shared/ai';
import { findQuote, occurrenceAt } from '../../../shared/anchor';
import { findInvocations } from '../../../shared/brand';
import type { Thought, ThoughtKind, ThoughtOrigin } from '../../../shared/types';
import { HttpError } from '../../lib/http';
import { newId } from '../../lib/ids';
import { tx } from '../../db/index';
import { noteBlocks } from '../../notes/access';
import { addThoughtMessage, getThought, insertThought } from '../../thoughts/repo';
import { normalizeThreadOutput } from '../validate';
import {
  buildMessages, callJson, guardProvider, maybeImages, maybeSearch, noteContext, record, usageNow, webWanted,
  type StreamSink, type TaskEnv, type TaskResponse,
} from './common';

export type ThreadRequest = AskRequest | AnswerRequest | VisualizeRequest;

export interface TaskOpts {
  sink?: StreamSink;
  /** Id for the AI message (announced in the SSE `start` event before the model answers). */
  aiMessageId?: string;
}

/** The thread id is client-generated: reject one that belongs to another user's thread. */
export function assertThoughtIdFree(env: TaskEnv, id: string): Thought | null {
  const mine = getThought(env.ctx, env.user.id, id);
  if (mine) return mine;
  const taken = env.ctx.db.prepare('SELECT 1 FROM thoughts WHERE id = ?').get(id);
  if (taken) throw new HttpError(400, 'bad_request', 'That thread id is already in use.');
  return null;
}

/** Occurrence of `quote` in the server's copy of the block, when it can tell; else 0. */
function occurrenceInBlock(env: TaskEnv, blockId: string | null, quote: string): number {
  if (!blockId) return 0;
  const b = noteBlocks(env.note).find((x) => x.blockId === blockId);
  if (!b) return 0;
  const m = findQuote([b.text], quote);
  return m ? occurrenceAt(b.text, quote, m.start) : 0;
}

export async function runThreadTask(env: TaskEnv, req: ThreadRequest, opts: TaskOpts = {}): Promise<TaskResponse> {
  const quote = req.task === 'answer' ? req.invocation.trim() : req.quote;
  const message =
    req.task === 'answer'
      ? (findInvocations(req.invocation)[0]?.request ?? req.invocation).trim()
      : (req.message ?? '').trim();
  const kindFixed: ThoughtKind | null = req.task === 'answer' ? 'answer' : req.task === 'visualize' ? 'sketch' : null;
  const origin: ThoughtOrigin = req.task;

  // A retried request for a thread that already exists: return it, don't ask again.
  const existing = assertThoughtIdFree(env, req.thoughtId);
  if (existing && existing.messages.some((m) => m.author === 'ai')) {
    return { requestId: req.requestId, said: true, thoughts: [existing], drawing: req.task === 'visualize' ? true : undefined, usage: usageNow(env) };
  }

  const web = webWanted(env, req);
  const sources = await maybeSearch(env, req, [message, quote].filter(Boolean).join(' — '));
  const images = await maybeImages(env, req);
  const ctxText = noteContext(req.noteText || env.note.body_text || quote, quote, `${quote} ${message}`);
  const messages = buildMessages(
    env, req.task, sources.length > 0,
    { title: req.title || env.note.title, note: ctxText.note, excerpts: ctxText.excerpts, quote, message: message || undefined, web: sources },
    images,
  );
  const sink = req.task === 'visualize' ? undefined : opts.sink;
  const call = await guardProvider(env, req.task, web, () => callJson(env, messages, normalizeThreadOutput, { sink }));
  if (!call.value) {
    record(env, req.task, false, web, call.usage);
    throw new HttpError(502, 'model_error', 'The AI could not answer just now. Try again in a moment.');
  }
  const out = call.value;
  const kind: ThoughtKind = kindFixed ?? (out.kind === 'remark' ? 'remark' : 'question');
  const drawing = req.task === 'visualize' ? true : out.draw;
  const drawBrief = out.drawBrief ?? (drawing ? [quote, message].filter(Boolean).join(' — ') : undefined);

  const persona = env.persona;
  tx(env.ctx.db, () => {
    if (!existing) {
      insertThought(env.ctx, env.user.id, {
        id: req.thoughtId, noteId: env.note.id, kind, origin, quote, blockId: req.blockId,
        occurrence: occurrenceInBlock(env, req.blockId, quote),
        personaId: persona?.personaId ?? null, personaVersionId: persona?.id ?? null,
      });
      // The writer's own question is part of the thread (ask/visualize with a message).
      if (req.task !== 'answer' && message) {
        addThoughtMessage(env.ctx, env.user.id, { thoughtId: req.thoughtId, author: 'user', text: message });
      }
    }
    addThoughtMessage(env.ctx, env.user.id, {
      id: opts.aiMessageId ?? newId(), thoughtId: req.thoughtId, author: 'ai', text: out.text, sources,
    });
  });
  record(env, req.task, true, web, call.usage);
  const t = getThought(env.ctx, env.user.id, req.thoughtId);
  return {
    requestId: req.requestId,
    said: true,
    thoughts: t ? [t] : [],
    drawing: drawing || undefined,
    drawBrief: drawing ? drawBrief : undefined,
    usage: usageNow(env),
  };
}
