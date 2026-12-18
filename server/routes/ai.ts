// OWNER: S05 ai-tasks. POST /api/ai: read, ask, answer, reply, visualize, draw.
// JSON by default; ask/answer/reply stream over SSE with `stream: true`.
import { Router } from 'express';
import type { AiErrorBody } from '../../shared/ai';
import type { AiErrorDetail } from '../../shared/aiError';
import { describeModelError, TASK_MODEL_FAILED, viewerIsOwner, type ErrorViewer } from '../ai/errorDetail';
import { ROUTES } from '../../shared/api';
import { HttpError, currentUser, h, type Ctx } from '../lib/http';
import { newId } from '../lib/ids';
import { openSse } from '../lib/sse';
import { STREAMABLE_TASKS, executeAiTask, prepareAiTask } from '../ai/tasks/index';

function errorBody(e: unknown, viewer: ErrorViewer): AiErrorBody {
  if (e instanceof HttpError) {
    const code = (['limit', 'ai_unavailable', 'bad_request', 'model_error', 'not_found'] as const).find((c) => c === e.code) ?? 'model_error';
    return {
      error: code,
      message: e.message,
      ...(e.extra?.usage ? { usage: e.extra.usage as AiErrorBody['usage'] } : {}),
      ...(e.extra?.errorDetail ? { errorDetail: e.extra.errorDetail as AiErrorDetail } : {}),
    };
  }
  return { error: 'model_error', message: TASK_MODEL_FAILED, errorDetail: describeModelError(e, viewer) };
}

export function aiRouter(ctx: Ctx): Router {
  const r = Router();

  r.post(ROUTES.ai, h(async (req, res) => {
    const user = currentUser(res);
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });

    // Plain HTTP errors (400/404/429/503) happen before any stream opens.
    const prepared = prepareAiTask(ctx, user, req.body, ac.signal);
    const body = prepared.req;

    if (!(body.stream && STREAMABLE_TASKS.has(body.task))) {
      const out = await executeAiTask(prepared);
      res.json(out);
      return;
    }

    const sse = openSse(res);
    const aiMessageId = newId();
    const thoughtId = 'thoughtId' in body ? body.thoughtId : undefined;
    sse.send({ type: 'start', requestId: body.requestId, thoughtId, messageId: aiMessageId });
    let sent = '';
    try {
      const out = await executeAiTask(
        { ...prepared, env: { ...prepared.env, signal: sse.signal } },
        {
          aiMessageId,
          sink: {
            signal: sse.signal,
            delta(text) { sent += text; sse.send({ type: 'delta', text }); },
          },
        },
      );
      const msg = out.thoughts[0]?.messages.find((m) => m.id === aiMessageId);
      // Concatenated deltas equal the final text whenever the stream was a prefix of it.
      if (msg && msg.text.startsWith(sent) && msg.text.length > sent.length) {
        sse.send({ type: 'delta', text: msg.text.slice(sent.length) });
      }
      if (msg?.sources.length) sse.send({ type: 'sources', sources: msg.sources });
      sse.send({ type: 'done', response: out });
    } catch (e) {
      sse.send({ type: 'error', error: errorBody(e, { provider: prepared.env.provider, owner: viewerIsOwner(ctx, user.id) }) });
    } finally {
      sse.close();
    }
  }));

  return r;
}
