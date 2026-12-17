// OWNER: S08 readalong-client. Turns any failure of an AI call into one calm, classified outcome.
// AI problems never block writing: callers use this to decide between "pause and show a notice",
// "retry quietly later" and "drop it".
import { ApiError } from '../lib/api';
import { noteSession } from '../state/noteSession';

export type AiFailureKind =
  | 'limit' // 429: over this period's limit
  | 'unavailable' // 503: no provider / AI switched off
  | 'offline' // the server can't be reached
  | 'server' // 5xx (other than 503) or a model error: worth a retry with backoff
  | 'rejected' // 4xx: retrying the same request won't help
  | 'aborted'; // the caller cancelled

export interface AiFailure {
  kind: AiFailureKind;
  status: number;
  /** Calm, user-facing text. */
  message: string;
}

export const NOTICE_LIMIT = "You've reached this period's limit for margin notes. Keep writing: everything is saved.";
export const NOTICE_UNAVAILABLE = 'Margin notes are resting for now. Keep writing: everything is saved.';
export const NOTICE_OFFLINE = "Can't reach the server. Reading picks up again when you're back.";
export const NOTICE_FAILED = "That one didn't go through. Try again in a moment.";

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function classifyAiError(e: unknown): AiFailure {
  if (e instanceof ApiError) {
    const s = e.status;
    if (s === 429 || e.code === 'limit') return { kind: 'limit', status: 429, message: e.message?.trim() ? e.message : NOTICE_LIMIT };
    if (s === 503 || e.code === 'ai_unavailable') {
      return { kind: 'unavailable', status: 503, message: e.message?.trim() ? e.message : NOTICE_UNAVAILABLE };
    }
    if (s === 0) return { kind: 'offline', status: 0, message: NOTICE_OFFLINE };
    if (s >= 500 || e.code === 'model_error') return { kind: 'server', status: s, message: NOTICE_FAILED };
    return { kind: 'rejected', status: s, message: NOTICE_FAILED };
  }
  if (e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError') {
    return { kind: 'aborted', status: 0, message: '' };
  }
  // fetch() rejects with a TypeError on network failure; a JSON parse error of an HTML error page
  // (proxy down) is a SyntaxError. Both mean "can't reach the server right now".
  if (e instanceof TypeError || e instanceof SyntaxError || isOffline()) {
    return { kind: 'offline', status: 0, message: NOTICE_OFFLINE };
  }
  return { kind: 'server', status: 500, message: NOTICE_FAILED };
}

/** Map an SSE error body (`{error, message}`) to the same ApiError a plain JSON call throws. */
export function apiErrorFromCode(code: string, message: string, body?: unknown): ApiError {
  const status =
    code === 'limit' ? 429 : code === 'ai_unavailable' ? 503 : code === 'model_error' ? 502 : code === 'not_found' ? 404 : code === 'bad_request' ? 400 : 500;
  return new ApiError(status, code, message, body ?? null);
}

/** Show the one calm AI notice (limit / unavailable). Returns the text so the caller can clear it later. */
export function showAiNotice(message: string): string {
  noteSession.patch({ aiNotice: message });
  return message;
}

/** Clear the notice only if it is still the one we set. */
export function clearAiNotice(message: string | null): void {
  if (message && noteSession.get().aiNotice === message) noteSession.patch({ aiNotice: null });
}
