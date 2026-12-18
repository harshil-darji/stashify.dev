// One place that turns any AI failure into the short, safe AiErrorDetail a person sees under
// "Details" (shared/aiError.ts). The side chat, the /api/ai tasks (read-along, asks, replies,
// sketches) and their routes all build their error payloads here.
//
// Safety: every string that leaves goes through redactSecrets() (keys, Bearer tokens,
// Authorization and Cookie headers, key=value secrets, long hex/base64 strings and JWTs) and
// stripUrls() (no userinfo, query or fragment). File paths and the top of a stack trace are
// kept only for the instance owner, in `debug`; everyone else gets them replaced with "…".
import { homedir } from 'node:os';
import {
  AI_ERROR_DEBUG_MAX, AI_ERROR_MESSAGE_MAX, type AiErrorCode, type AiErrorDetail,
} from '../../shared/aiError';
import type { AiErrorBody } from '../../shared/ai';
import { HttpError, type Ctx } from '../lib/http';
import { isOwner } from '../auth/roles';
import { ProviderError, type AiProvider } from './provider/types';

/** The friendly line the side chat shows for a model failure. */
export const CHAT_MODEL_FAILED = 'The model had trouble answering. Try again in a moment.';
/** The friendly line for anything else that broke while answering. */
export const CHAT_INTERNAL_FAILED = 'Something went wrong while answering.';
/** The friendly line for /api/ai tasks (margin notes, asks, replies, sketches). */
export const TASK_MODEL_FAILED = 'The AI could not answer just now. Try again in a moment.';

/** Who is asking and which provider was used. */
export interface ErrorViewer {
  /** The provider that failed, when one was picked. */
  provider?: Pick<AiProvider, 'name' | 'model'> & { label?: string } | null;
  /** The instance owner sees file paths and a stack excerpt in `debug`. */
  owner: boolean;
}

// ---------------------------------------------------------------- redaction

const REDACTED = '[redacted]';

/**
 * Remove anything that looks like a credential. `extra` are known secrets (the API key in use)
 * that are cut out verbatim first.
 */
export function redactSecrets(text: string, extra: (string | null | undefined)[] = []): string {
  let out = text;
  for (const k of extra) if (k && k.length >= 6) out = out.split(k).join(REDACTED);
  out = out
    // Header lines: everything after the name.
    .replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key)\s*[:=]\s*[^\r\n,;]*/gi, `$1: ${REDACTED}`)
    .replace(/\bBearer\s+[^\s"',;]+/gi, `Bearer ${REDACTED}`)
    .replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, `Basic ${REDACTED}`)
    // key=value / "key": "value" pairs for secret-sounding names.
    .replace(
      /(["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|session|sid|auth)\b["']?\s*[:=]\s*)(["']?)[^\s"',;&}]+\2/gi,
      `$1$2${REDACTED}$2`,
    )
    // Vendor key shapes: sk-..., sk-ant-..., sk-proj-..., rk-, pk-, xai-, gsk_, ghp_, AIza...
    .replace(/\b(?:sk|rk|pk|xai)-[A-Za-z0-9_*.-]{6,}/gi, REDACTED)
    .replace(/\b(?:gsk|ghp|gho|ghu|ghs|github_pat|hf|glpat)_[A-Za-z0-9_]{10,}/g, REDACTED)
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, REDACTED)
    // JWTs.
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED)
    // Long hex, and long base64-ish runs that mix cases and digits.
    .replace(/\b[a-f0-9]{32,}\b/gi, REDACTED)
    .replace(/[A-Za-z0-9+_=-]{32,}/g, (m) => (/[a-z]/.test(m) && /[A-Z]/.test(m) && /[0-9]/.test(m) ? REDACTED : m));
  return out;
}

const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()\]]+/gi;

/** Every URL reduced to scheme://host/path: no user name, password, query or fragment. */
export function stripUrls(text: string): string {
  return text.replace(URL_RE, (raw) => {
    // Keep a trailing sentence mark outside the URL.
    const tail = /[.,;:!?]+$/.exec(raw)?.[0] ?? '';
    const s = tail ? raw.slice(0, -tail.length) : raw;
    try {
      const u = new URL(s);
      const path = u.pathname === '/' && !s.endsWith('/') ? '' : u.pathname;
      return `${u.protocol}//${u.host}${path}${tail}`;
    } catch {
      return `${s.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1').replace(/[?#].*$/, '')}${tail}`;
    }
  });
}

/** File paths (POSIX and Windows) replaced with "…"; URLs are left alone. */
export function stripPaths(text: string): string {
  const urls: string[] = [];
  let out = text.replace(URL_RE, (m) => { urls.push(m); return `\u0000${urls.length - 1}\u0000`; });
  const home = homedir();
  if (home && home.length > 1) out = out.split(home).join('~');
  out = out
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@+-]+){2,}\/?/g, '…')
    .replace(/~\/[\w.@+/-]+/g, '…')
    .replace(/\b[A-Za-z]:\\[^\s"']+/g, '…')
    .replace(/\\\\[^\s"']+/g, '…');
  // eslint-disable-next-line no-control-regex
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => urls[Number(i)]);
}

/** No ANSI codes, one line, whitespace collapsed, at most `max` characters. */
function oneLine(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Several lines kept (for `debug`), each tidied, at most `max` characters. */
function block(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).join('\n');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Make text safe to show: secrets and URL credentials always go; paths go unless `owner`. */
export function sanitizeForViewer(text: string, owner: boolean, secrets: (string | null | undefined)[] = []): string {
  const clean = stripUrls(redactSecrets(text, secrets));
  return owner ? clean : stripPaths(clean);
}

// ---------------------------------------------------------------- classification

/** The engine as a person knows it. */
export function engineLabel(p: ErrorViewer['provider']): string {
  if (!p) return 'AI';
  if (p.label) return p.label;
  if (p.name === 'openai') return 'OpenAI-compatible';
  if (p.name === 'mock') return 'Mock AI';
  const id = p.name.startsWith('cli:') ? p.name.slice(4) : p.name;
  return id ? `${id[0].toUpperCase()}${id.slice(1)} CLI` : 'AI';
}

function modelOf(p: ErrorViewer['provider']): string | undefined {
  if (!p || !p.model || p.name === 'mock') return undefined;
  return p.model.slice(0, 120);
}

const isCli = (p: ErrorViewer['provider']) => !!p && p.name.startsWith('cli:');

/** Best guess at the kind from what we know (an explicit code wins). */
export function classify(message: string, status: number | undefined, cli: boolean, explicit?: AiErrorCode): AiErrorCode {
  if (explicit) return explicit;
  const m = message;
  if (status === 499 || /\bcancell?ed\b|\baborted\b/i.test(m)) return 'aborted';
  if (/not installed|\bENOENT\b|can't be run|\bEACCES\b|command not found/i.test(m)) return 'cli_missing';
  if (/^Sign in to |not (?:signed|logged) in|please (?:log|sign) in/i.test(m)) return 'cli_signed_out';
  if (status === 504 || status === 408 || /took too long|timed? ?out|\bETIMEDOUT\b/i.test(m)) return 'timeout';
  if (/more output than|too large|too long for|maximum context|context length|\b413\b/i.test(m) || status === 413) return 'too_large';
  if (/tried to use a tool/i.test(m)) return 'tool_use';
  if (/invalid url|failed to parse url|\bENOTFOUND\b|\bEAI_AGAIN\b|unsupported protocol|bad port/i.test(m)) return 'bad_url';
  if (/could not reach|\bECONNREFUSED\b|\bECONNRESET\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|fetch failed|socket hang up/i.test(m)) return 'unreachable';
  if (status === 401 || status === 403) return cli ? 'cli_signed_out' : 'auth';
  if (status === 404 || /model[^.]*(?:not found|does not exist|not exist)/i.test(m)) return 'model_not_found';
  if (status === 429 || /rate.?limit|quota|insufficient_quota/i.test(m)) return 'rate_limit';
  if (/not JSON|empty answer|empty stream|could not be read/i.test(m)) return 'bad_reply';
  if (status !== undefined && status >= 500) return 'server';
  return 'unknown';
}

/** One line on how to fix it, or undefined when there's nothing useful to say. */
export function hintFor(code: AiErrorCode, engine: string, message: string, owner: boolean): string | undefined {
  const settings = owner ? 'Settings › AI' : 'Settings › AI (if you use your own key; otherwise ask the owner of this site)';
  switch (code) {
    case 'cli_missing':
      return `Install ${engine} on the server and make sure it's on the PATH, or pick another engine in Settings › AI.`;
    case 'cli_signed_out':
      return `Sign in to ${engine} in a terminal on the server, then try again.`;
    case 'bad_url':
      return `Check the base URL in ${settings}. It should look like https://host/v1.`;
    case 'unreachable':
      return `Check that the AI server is running and that the base URL in ${settings} is right.`;
    case 'auth':
      return `Check the API key in ${settings}: it may be missing, mistyped, expired or without access to this model.`;
    case 'model_not_found':
      return `Check the model name in ${settings}. If it's right, check that the base URL ends in /v1.`;
    case 'rate_limit':
      return /quota|billing|insufficient/i.test(message)
        ? "You're out of quota with the provider. Check your plan and billing, then try again."
        : 'The provider is limiting requests. Wait a minute and try again.';
    case 'timeout':
      return 'The model took too long. Try again, ask for something shorter, or pick a faster model.';
    case 'aborted':
      return 'The request was stopped before it finished. Send it again when you are ready.';
    case 'too_large':
      return 'That was more than the model or this server accepts. Try a shorter request.';
    case 'server':
      return 'The provider had a problem on its side. Try again in a moment.';
    case 'tool_use':
      return 'The command-line tool tried to run a tool, which is not allowed here. Ask again, or try another model.';
    case 'bad_reply':
      return 'The model answered in a form that could not be read. Try again, or try another model.';
    case 'unknown':
      return undefined;
  }
}

/** Raw text worth keeping for the owner: the error's own extra info, its cause, its stack. */
function rawOf(e: unknown): string {
  if (!(e instanceof Error)) return typeof e === 'string' ? e : '';
  const parts: string[] = [];
  if (e instanceof ProviderError && e.info?.raw) parts.push(e.info.raw);
  const cause = (e as { cause?: unknown }).cause;
  if (cause instanceof Error) parts.push(`Caused by: ${(cause as NodeJS.ErrnoException).code ?? ''} ${cause.message}`.trim());
  if (!(e instanceof ProviderError) && e.stack) parts.push(e.stack.split('\n').slice(0, 6).join('\n'));
  return parts.join('\n');
}

/**
 * The detail for any thrown value. A ProviderError keeps its (already friendly) message; any
 * other error is a bug on our side, so non-owners get a plain line and the owner its message
 * and the top of its stack.
 */
export function describeModelError(e: unknown, viewer: ErrorViewer, secrets: (string | null | undefined)[] = []): AiErrorDetail {
  const p = viewer.provider ?? null;
  const engine = engineLabel(p);
  const model = modelOf(p);
  let message: string;
  let status: number | undefined;
  let code: AiErrorCode;
  if (e instanceof ProviderError) {
    status = typeof e.status === 'number' && e.status >= 100 ? e.status : undefined;
    message = e.message || 'The model returned an error.';
    code = classify(message, status, isCli(p), e.info?.code);
  } else if (e instanceof HttpError) {
    status = e.status;
    message = e.message;
    code = classify(message, undefined, isCli(p));
  } else {
    const raw = e instanceof Error ? e.message : '';
    message = viewer.owner && raw ? `Internal error: ${raw}` : 'Something went wrong on the server while answering.';
    code = classify(raw, undefined, isCli(p));
  }
  const detail: AiErrorDetail = {
    engine,
    code,
    message: oneLine(sanitizeForViewer(message, viewer.owner, secrets), AI_ERROR_MESSAGE_MAX) || 'The model returned an error.',
  };
  if (model) detail.model = model;
  if (status !== undefined && status !== 499) detail.status = status;
  const hint = hintFor(code, engine, message, viewer.owner);
  if (hint) detail.hint = hint;
  if (viewer.owner) {
    const raw = rawOf(e);
    if (raw) {
      const debug = block(sanitizeForViewer(raw, true, secrets), AI_ERROR_DEBUG_MAX);
      if (debug && debug !== detail.message) detail.debug = debug;
    }
  }
  return detail;
}

/** The detail for a reply that came back but could not be used (unparseable twice). */
export function unreadableReplyDetail(viewer: ErrorViewer): AiErrorDetail {
  const engine = engineLabel(viewer.provider);
  const d: AiErrorDetail = {
    engine, code: 'bad_reply', message: 'The model replied, but not in the form asked for (twice).',
    hint: hintFor('bad_reply', engine, '', viewer.owner),
  };
  const model = modelOf(viewer.provider);
  if (model) d.model = model;
  return d;
}

/** Is this user the instance owner? Never throws (an unknown user is not). */
export function viewerIsOwner(ctx: Ctx, userId: string): boolean {
  try {
    return isOwner(ctx.db, userId);
  } catch {
    return false;
  }
}

/** The 502 a task throws for a model failure, carrying the detail to the client. */
export function modelHttpError(detail: AiErrorDetail, message = TASK_MODEL_FAILED): HttpError {
  return new HttpError(502, 'model_error', message, { errorDetail: detail });
}

/** The SSE error body for a chat turn that failed. */
export function chatErrorBody(e: unknown, viewer: ErrorViewer): AiErrorBody {
  const message = e instanceof ProviderError ? CHAT_MODEL_FAILED : CHAT_INTERNAL_FAILED;
  return { error: 'model_error', message, errorDetail: describeModelError(e, viewer) };
}
