// What went wrong when the model could not answer, as the person sees it under "Details".
// The server builds one of these (server/ai/errorDetail.ts) for every AI failure that reaches
// a person: the side chat, margin threads and replies, selection asks, sketches and the
// read-along. The client shows it in a small popover next to the friendly one-line message.
// It never carries keys, tokens, cookies or URLs with credentials or query strings; file paths
// and stack traces appear only in `debug`, and only for the instance owner.

/** The kind of failure, so the popover can say how to fix it. */
export type AiErrorCode =
  | 'cli_missing' // the command-line tool isn't installed (or can't run) on the server
  | 'cli_signed_out' // the command-line tool isn't signed in
  | 'bad_url' // the base URL can't be used (malformed, unknown host)
  | 'unreachable' // nothing answered at the base URL (connection refused, reset)
  | 'auth' // 401/403: the API key is missing, wrong or not allowed
  | 'model_not_found' // 404: no such model (or a wrong path on the base URL)
  | 'rate_limit' // 429: too many requests, or out of quota
  | 'timeout' // the model took too long
  | 'aborted' // the request was cancelled
  | 'too_large' // the answer (or request) was bigger than allowed
  | 'server' // 5xx from the provider
  | 'tool_use' // the command-line tool tried to use a tool
  | 'bad_reply' // the reply could not be read (not JSON, empty)
  | 'unknown';

export const AI_ERROR_CODES: readonly AiErrorCode[] = [
  'cli_missing', 'cli_signed_out', 'bad_url', 'unreachable', 'auth', 'model_not_found', 'rate_limit',
  'timeout', 'aborted', 'too_large', 'server', 'tool_use', 'bad_reply', 'unknown',
];

export interface AiErrorDetail {
  /** Which engine answered: "Claude Code", "OpenAI-compatible", "Mock AI". */
  engine: string;
  /** The model name, when there is one worth showing. */
  model?: string;
  /** HTTP status from the provider, when there was one. */
  status?: number;
  code: AiErrorCode;
  /** Short, sanitized message (no secrets; no paths unless the viewer is the owner). */
  message: string;
  /** One line on how to fix it, when the cause is known. */
  hint?: string;
  /** Owner only: more of the raw error (paths, the top of a stack trace), secrets removed. */
  debug?: string;
}

/** Longest `message` the server sends. */
export const AI_ERROR_MESSAGE_MAX = 300;
/** Longest `debug` the server sends. */
export const AI_ERROR_DEBUG_MAX = 1200;

/** A short title for each kind, shown as the popover's heading. */
export const AI_ERROR_TITLES: Record<AiErrorCode, string> = {
  cli_missing: 'Tool not installed',
  cli_signed_out: 'Tool not signed in',
  bad_url: 'Bad base URL',
  unreachable: "Couldn't connect",
  auth: 'API key rejected',
  model_not_found: 'Model not found',
  rate_limit: 'Rate limited',
  timeout: 'Timed out',
  aborted: 'Cancelled',
  too_large: 'Too large',
  server: 'Provider error',
  tool_use: 'Tool use refused',
  bad_reply: 'Unreadable reply',
  unknown: 'Unknown error',
};

/** "OpenAI-compatible · gpt-4o-mini", or just the engine when the model adds nothing. */
export function engineLine(d: Pick<AiErrorDetail, 'engine' | 'model'>): string {
  return d.model && d.model !== d.engine ? `${d.engine} · ${d.model}` : d.engine;
}

/** Plain text for "Copy details". */
export function formatErrorDetail(d: AiErrorDetail): string {
  const lines = [
    `Error: ${AI_ERROR_TITLES[d.code] ?? d.code} (${d.code})`,
    `Engine: ${engineLine(d)}`,
  ];
  if (d.status !== undefined) lines.push(`Status: ${d.status}`);
  lines.push(`Message: ${d.message}`);
  if (d.hint) lines.push(`Fix: ${d.hint}`);
  if (d.debug) lines.push('', d.debug);
  return lines.join('\n');
}

/** A detail from untrusted JSON, or null when it isn't one. Extra fields are dropped. */
export function readErrorDetail(v: unknown): AiErrorDetail | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.engine !== 'string' || typeof o.message !== 'string') return null;
  const code = AI_ERROR_CODES.includes(o.code as AiErrorCode) ? (o.code as AiErrorCode) : 'unknown';
  const out: AiErrorDetail = { engine: o.engine, code, message: o.message };
  if (typeof o.model === 'string' && o.model) out.model = o.model;
  if (typeof o.status === 'number' && Number.isFinite(o.status)) out.status = o.status;
  if (typeof o.hint === 'string' && o.hint) out.hint = o.hint;
  if (typeof o.debug === 'string' && o.debug) out.debug = o.debug;
  return out;
}
