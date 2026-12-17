// OWNER: S08 readalong-client. Frozen exports. Single place the client calls /api/ai.
import type { AiRequest, AiResponse, AiStreamEvent } from '../../../shared/ai';
import { api } from '../lib/api';
import { postSse } from '../lib/sse';
import { ROUTES } from '../../../shared/api';

/** Non-streaming call (read, visualize, draw). */
export function callAi(req: AiRequest): Promise<AiResponse> {
  return api.ai(req);
}

/** Streaming call (ask, answer, reply). onEvent gets start/delta/sources; resolves with the final response. */
export async function streamAi(req: AiRequest, onEvent: (e: AiStreamEvent) => void, signal?: AbortSignal): Promise<AiResponse> {
  let final: AiResponse | null = null;
  for await (const ev of postSse(ROUTES.ai, { ...req, stream: true }, signal)) {
    onEvent(ev);
    if (ev.type === 'done' && ev.response) final = ev.response;
    if (ev.type === 'error') throw new Error(ev.error.message);
  }
  if (!final) throw new Error('The response ended early.');
  return final;
}
