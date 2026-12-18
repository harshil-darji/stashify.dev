// OWNER: S05 ai-tasks. Shared plumbing for every task: context gathering, model calls with
// one JSON retry, streaming of the "text" field, usage recording and error mapping.
import type { Ctx } from '../../lib/http';
import { HttpError } from '../../lib/http';
import type { AiResponse, AiRequest } from '../../../shared/ai';
import type { Memory, PersonaVersion, Source, User } from '../../../shared/types';
import type { NoteRow } from '../../notes/access';
import { getProvider } from '../provider/index';
import { ProviderError, type AiProvider, type ChatMsg, type ContentPart, type TokenUsage } from '../provider/types';
import { parseModelJson, extractPartialStringField } from '../provider/json';
import { recordUsage, usageInfo } from '../usage';
import { resolvePersona } from '../../personas/resolve';
import { listMemories } from '../../memory/repo';
import { webSearch, webSearchAvailable } from '../../search/index';
import { loadImageDataUrls } from '../../assets/store';
import { buildSystemPrompt, type PromptTask } from '../prompts/system';
import { buildUserPrompt, type PromptParts } from '../prompts/sections';
import { extraExcerpts, windowNote } from '../context';
import { describeModelError, modelHttpError, unreadableReplyDetail, viewerIsOwner, type ErrorViewer } from '../errorDetail';

/** Extra line appended when the first answer wasn't parseable JSON. */
export const JSON_RETRY_LINE = 'Reply with only the JSON object.';

/** What a task returns to the route. `drawBrief` is an optional addition to AiResponse. */
export type TaskResponse = AiResponse & { drawBrief?: string };

/** Receives streamed text (ask/answer/reply with stream:true). */
export interface StreamSink {
  delta(text: string): void;
  readonly signal?: AbortSignal;
}

export interface TaskEnv {
  ctx: Ctx;
  user: User;
  note: NoteRow;
  provider: AiProvider;
  persona: PersonaVersion | null;
  memories: Memory[];
  now: string;
  signal?: AbortSignal;
}

/** "2026-12-17 14:05, Thursday (Europe/Berlin)" in the writer's zone (UTC if unknown). */
export function formatNow(ms: number, timeZone?: string): string {
  const fmt = (tz: string) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long', hour12: false,
    }).formatToParts(new Date(ms));
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}, ${g('weekday')} (${tz})`;
  };
  if (timeZone) {
    try { return fmt(timeZone); } catch { /* invalid zone */ }
  }
  return fmt('UTC');
}

/** The provider or 503. */
export function requireProvider(ctx: Ctx, userId: string): AiProvider {
  const p = getProvider(ctx, userId);
  if (!p) throw new HttpError(503, 'ai_unavailable', 'The AI is not available right now. Your writing still saves as usual.');
  return p;
}

/** A persona version by id (any owner; used to keep an existing thread's voice). */
export function personaVersionById(ctx: Ctx, versionId: string | null): PersonaVersion | null {
  if (!versionId) return null;
  try {
    const r = ctx.db.prepare('SELECT * FROM persona_versions WHERE id = ?').get(versionId) as
      | { id: string; persona_id: string; version: number; name: string; tagline: string; approach: string; eagerness: PersonaVersion['eagerness']; default_voice: string | null; created_at: number }
      | undefined;
    if (!r) return null;
    return {
      id: r.id, personaId: r.persona_id, version: r.version, name: r.name, tagline: r.tagline, approach: r.approach,
      eagerness: r.eagerness, defaultVoice: r.default_voice, createdAt: r.created_at,
    };
  } catch {
    return null;
  }
}

export function makeEnv(ctx: Ctx, user: User, note: NoteRow, provider: AiProvider, req: AiRequest, signal?: AbortSignal): TaskEnv {
  let persona: PersonaVersion | null = null;
  try { persona = resolvePersona(ctx, user.id, note.persona_id); } catch { persona = null; }
  return {
    ctx, user, note, provider, persona,
    memories: listMemories(ctx, user.id),
    now: formatNow(ctx.now(), req.timeZone),
    signal,
  };
}

/** Whether web lookup applies to this call: the request override, else the note toggle; needs a provider. */
export function webWanted(env: TaskEnv, req: AiRequest): boolean {
  const on = req.web ?? env.note.web_enabled === 1;
  return on && webSearchAvailable(env.ctx);
}

export async function maybeSearch(env: TaskEnv, req: AiRequest, query: string): Promise<Source[]> {
  if (!webWanted(env, req) || !query.trim()) return [];
  try {
    return await webSearch(env.ctx, query.trim().slice(0, 300), { limit: 5, signal: env.signal, provider: env.provider });
  } catch {
    return [];
  }
}

export async function maybeImages(env: TaskEnv, req: AiRequest): Promise<string[]> {
  if (!env.provider.vision || !req.imageIds?.length) return [];
  try {
    return (await loadImageDataUrls(env.ctx, env.user.id, req.imageIds)).slice(0, 4);
  } catch {
    return [];
  }
}

/**
 * Note context for a prompt: the whole note, or a window around `focus` on long notes,
 * plus retrieved excerpts relevant to `query` that the window left out.
 */
export function noteContext(noteText: string, focus: string, query?: string): { note: string; excerpts: string[] } {
  const note = windowNote(noteText, focus);
  if (note === noteText || !query?.trim()) return { note, excerpts: [] };
  return { note, excerpts: extraExcerpts(noteText, query, note).map((c) => c.text) };
}

export function buildMessages(
  env: TaskEnv,
  task: PromptTask,
  web: boolean,
  parts: Omit<PromptParts, 'task' | 'now' | 'goal'>,
  images: string[] = [],
  goal?: string,
): ChatMsg[] {
  const g = goal ?? env.note.goal ?? '';
  const system = buildSystemPrompt({
    task, persona: env.persona, goal: g, memories: env.memories, userName: env.user.displayName, now: env.now, web,
    cowriter: env.note.cowriter === 1,
  });
  const user = buildUserPrompt({ ...parts, task, now: env.now, goal: g });
  const content: string | ContentPart[] = images.length
    ? [{ type: 'text', text: user }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))]
    : user;
  return [{ role: 'system', content: system }, { role: 'user', content }];
}

export interface JsonCall<T> {
  value: T | null;
  usage: TokenUsage;
  /** Text streamed to the sink (may differ from the final validated text). */
  streamed: string;
}

const addUsage = (a: TokenUsage, b?: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: a.inputTokens + (b?.inputTokens ?? 0),
  outputTokens: a.outputTokens + (b?.outputTokens ?? 0),
});

/**
 * Call the model in JSON mode and validate with `check`. If the answer isn't usable,
 * retry once with JSON_RETRY_LINE appended. With a sink, the first attempt streams and
 * the growing "text" field is forwarded as deltas.
 */
export async function callJson<T>(
  env: TaskEnv,
  messages: ChatMsg[],
  check: (v: unknown) => T | null,
  opts: { sink?: StreamSink; maxTokens?: number; temperature?: number } = {},
): Promise<JsonCall<T>> {
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let streamed = '';
  const signal = opts.sink?.signal ?? env.signal;
  const req = { json: true, maxTokens: opts.maxTokens ?? 800, temperature: opts.temperature ?? 0.4, signal };

  const attempt = async (msgs: ChatMsg[], stream: boolean): Promise<string> => {
    if (!stream || !opts.sink) {
      const r = await env.provider.complete({ ...req, messages: msgs });
      usage = addUsage(usage, r.usage);
      return r.text;
    }
    let buf = '';
    let doneText: string | null = null;
    for await (const ch of env.provider.stream({ ...req, messages: msgs })) {
      if (ch.type === 'delta') {
        buf += ch.text;
        const partial = extractPartialStringField(buf, 'text');
        if (partial !== null && partial.length > streamed.length && partial.startsWith(streamed)) {
          opts.sink.delta(partial.slice(streamed.length));
          streamed = partial;
        }
      } else {
        usage = addUsage(usage, ch.result.usage);
        doneText = ch.result.text;
      }
    }
    return doneText ?? buf;
  };

  const first = await attempt(messages, true);
  let value = check(parseModelJson(first));
  if (value === null) {
    const retry: ChatMsg[] = [...messages, { role: 'assistant', content: first.slice(0, 4000) }, { role: 'user', content: JSON_RETRY_LINE }];
    const second = await attempt(retry, false);
    value = check(parseModelJson(second));
  }
  return { value, usage, streamed };
}

/** Map provider failures (errors, timeouts, aborts) to 502 model_error; record them as uncounted usage. */
export async function guardProvider<T>(env: TaskEnv, task: string, web: boolean, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    recordUsage(env.ctx, env.user.id, { task, counted: false, web });
    if (!(e instanceof ProviderError)) console.error(`[ai] ${task} failed:`, (e as Error)?.message ?? e);
    throw modelHttpError(describeModelError(e, errorViewer(env)));
  }
}

/** Who sees a failure of this task, for the error detail (the owner also sees paths). */
export function errorViewer(env: TaskEnv): ErrorViewer {
  return { provider: env.provider, owner: viewerIsOwner(env.ctx, env.user.id) };
}

/** The model answered twice, but never in the shape asked for: a 502 with a bad_reply detail. */
export function unreadableReply(env: TaskEnv): HttpError {
  return modelHttpError(unreadableReplyDetail(errorViewer(env)));
}

export function record(env: TaskEnv, task: string, counted: boolean, web: boolean, usage: TokenUsage): void {
  recordUsage(env.ctx, env.user.id, { task, counted, web, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
}

export function usageNow(env: TaskEnv) {
  return usageInfo(env.ctx, env.user.id);
}
