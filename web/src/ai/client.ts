// OWNER: S08 readalong-client. Frozen exports. Single place the client calls /api/ai.
import type { AiRequest, AiResponse, AiStreamEvent } from '../../../shared/ai';
import { api } from '../lib/api';
import { postSse } from '../lib/sse';
import { ROUTES } from '../../../shared/api';
import { apiErrorFromCode } from './errors';

/** Non-streaming call (read, visualize, draw). Rejects with ApiError (429 limit, 503 unavailable, ...). */
export function callAi(req: AiRequest): Promise<AiResponse> {
  return api.ai(req);
}

/**
 * Streaming call (ask, answer, reply). onEvent gets start/delta/sources; resolves with the final response.
 * An SSE `error` event rejects with the same ApiError a JSON call would (status from the error code),
 * so callers can tell a limit (429) from an outage (503) either way.
 */
export async function streamAi(req: AiRequest, onEvent: (e: AiStreamEvent) => void, signal?: AbortSignal): Promise<AiResponse> {
  let final: AiResponse | null = null;
  for await (const ev of postSse(ROUTES.ai, { ...req, stream: true }, signal)) {
    if (ev.type === 'error') throw apiErrorFromCode(ev.error.error, ev.error.message, ev.error);
    onEvent(ev);
    if (ev.type === 'done' && ev.response) final = ev.response;
  }
  if (!final) throw new TypeError('The response ended early.');
  return final;
}
