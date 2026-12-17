// OWNER: S04 ai-provider. OpenAI-compatible transport (OpenAI, Ollama, LM Studio, vLLM, ...).
// POST {baseUrl}/chat/completions, JSON mode with a fallback for servers that reject it,
// SSE streaming, vision content parts, optional /audio/speech TTS. Errors become ProviderError.
// The API key is sent only in the Authorization header and never appears in errors or logs.
import type { AiProvider, ChatMsg, CompletionRequest, CompletionResult, ContentPart, StreamChunk, TokenUsage } from './types';
import { ProviderError } from './types';

export interface OpenAiOptions {
  baseUrl: string;
  /** Optional: local servers (Ollama, LM Studio, vLLM) usually need none. */
  apiKey?: string;
  model: string;
  vision?: boolean;
  timeoutMs?: number;
  /** Model for /audio/speech. When unset, speak() is not offered. */
  ttsModel?: string | null;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Retries for 429 / 5xx (default 2). */
  maxRetries?: number;
  /** Cap on one retry wait in ms (default 4000). */
  maxRetryDelayMs?: number;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/** Strip anything that looks like a key from upstream text before it travels further. */
export function redactSecrets(text: string, key?: string): string {
  let out = text;
  if (key && key.length >= 6) out = out.split(key).join('[redacted]');
  out = out.replace(/\b(sk|rk|pk)-[A-Za-z0-9_*.-]{6,}/g, '[redacted]');
  out = out.replace(/Bearer\s+[A-Za-z0-9_.\-*]{6,}/gi, 'Bearer [redacted]');
  return out;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function messageText(m: ChatMsg): string {
  if (typeof m.content === 'string') return m.content;
  return m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal?.reason); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(res: Response, attempt: number, cap: number): number {
  const ra = res.headers.get('retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return Math.min(cap, Math.max(0, secs * 1000));
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.min(cap, Math.max(0, at - Date.now()));
  }
  return Math.min(cap, 400 * 2 ** attempt);
}

type Body = Record<string, unknown>;

/** Reasoning models on local servers (Ollama, vLLM, LM Studio) may open their content with a
 *  <think>…</think> block. It is never part of the answer. */
export function stripThinking(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

/** Streaming twin of stripThinking: holds back a leading <think> block and emits the rest. */
export class ThinkFilter {
  private head = '';
  private state: 'start' | 'thinking' | 'pass' = 'start';
  push(delta: string): string {
    if (this.state === 'pass') return delta;
    this.head += delta;
    if (this.state === 'start') {
      const lead = this.head.trimStart();
      if ('<think>'.startsWith(lead.slice(0, 7).toLowerCase()) && lead.length < 7) return '';
      if (!lead.toLowerCase().startsWith('<think>')) { this.state = 'pass'; const out = this.head; this.head = ''; return out; }
      this.state = 'thinking';
    }
    const end = this.head.toLowerCase().indexOf('</think>');
    if (end === -1) return '';
    const rest = this.head.slice(end + '</think>'.length).replace(/^\s+/, '');
    this.head = '';
    this.state = 'pass';
    return rest;
  }
  /** At the end of the stream: whatever was held back that was not thinking. */
  flush(): string {
    if (this.state === 'start') { const out = this.head; this.head = ''; return out; }
    return '';
  }
}

/** Which optional request fields a 400 complains about; each gets dropped or swapped once. */
function adjustForBadRequest(body: Body, message: string): Body | null {
  const msg = message.toLowerCase();
  if (body.response_format && /response_format|json_object|json mode|response format/.test(msg)) {
    const { response_format: _rf, ...rest } = body;
    return rest;
  }
  if (body.stream_options && /stream_options|include_usage/.test(msg)) {
    const { stream_options: _so, ...rest } = body;
    return rest;
  }
  if (body.max_tokens !== undefined && /max_tokens/.test(msg) && /max_completion_tokens/.test(msg)) {
    const { max_tokens, ...rest } = body;
    return { ...rest, max_completion_tokens: max_tokens };
  }
  if (body.temperature !== undefined && /temperature/.test(msg)) {
    const { temperature: _t, ...rest } = body;
    return rest;
  }
  return null;
}

export class OpenAiProvider implements AiProvider {
  readonly name = 'openai' as const;
  readonly model: string;
  readonly vision: boolean;
  readonly speak?: AiProvider['speak'];
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly maxRetryDelayMs: number;

  constructor(opts: OpenAiOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey ?? '';
    this.model = opts.model;
    this.vision = opts.vision ?? true;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.fetchImpl = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.maxRetries = opts.maxRetries ?? 2;
    this.maxRetryDelayMs = opts.maxRetryDelayMs ?? 4000;
    const ttsModel = opts.ttsModel;
    if (ttsModel) {
      this.speak = (text, voice, speed, signal) => this.speakImpl(ttsModel, text, voice, speed, signal);
    }
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (this.apiKey) h.authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  /** Content parts pass through for vision models; text-only models get the text parts only. */
  private prepareMessages(messages: ChatMsg[]): unknown[] {
    return messages.map((m) => {
      if (typeof m.content === 'string') return { role: m.role, content: m.content };
      if (this.vision) {
        return {
          role: m.role,
          content: m.content.map((p: ContentPart) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image_url.url } })),
        };
      }
      return { role: m.role, content: messageText(m) };
    });
  }

  private baseBody(req: CompletionRequest): Body {
    const body: Body = { model: this.model, messages: this.prepareMessages(req.messages) };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
    if (req.json) body.response_format = { type: 'json_object' };
    return body;
  }

  private signalFor(signal?: AbortSignal): { signal: AbortSignal; timeout: AbortSignal } {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, timeout };
  }

  private toProviderError(err: unknown, timeout: AbortSignal, outer?: AbortSignal): ProviderError {
    if (err instanceof ProviderError) return err;
    if (timeout.aborted && !outer?.aborted) return new ProviderError('The AI took too long to answer.', 504);
    if (outer?.aborted) return new ProviderError('The AI request was cancelled.', 499);
    const msg = err instanceof Error ? err.message : String(err);
    return new ProviderError(`Could not reach the AI server (${redactSecrets(msg, this.apiKey)}).`);
  }

  private async errorFrom(res: Response): Promise<ProviderError> {
    let detail = '';
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        detail = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message ?? text;
      } catch { detail = text; }
    } catch { /* ignore */ }
    detail = redactSecrets(detail.slice(0, 500), this.apiKey).trim();
    if (res.status === 429) return new ProviderError(`The AI service is rate limiting requests${detail ? `: ${detail}` : '.'}`, 429);
    if (res.status === 401 || res.status === 403) return new ProviderError(`The AI service rejected the API key${detail ? `: ${detail}` : '.'}`, res.status);
    return new ProviderError(`The AI service returned ${res.status}${detail ? `: ${detail}` : '.'}`, res.status);
  }

  /** POST with retries for 429/5xx and one-at-a-time fallbacks for 400s on optional fields. */
  private async post(path: string, body: Body, signal: AbortSignal): Promise<Response> {
    let current = body;
    let attempt = 0;
    for (let adjustments = 0; ; ) {
      const res = await this.fetchImpl(this.baseUrl + path, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(current),
        signal,
      });
      if (res.ok) return res;
      if ((res.status === 400 || res.status === 422) && adjustments < 4) {
        const err = await this.errorFrom(res);
        const next = adjustForBadRequest(current, err.message);
        if (next) { current = next; adjustments++; continue; }
        throw err;
      }
      if (RETRY_STATUS.has(res.status) && attempt < this.maxRetries) {
        const wait = retryDelay(res, attempt, this.maxRetryDelayMs);
        await res.body?.cancel().catch(() => undefined);
        attempt++;
        await sleep(wait, signal);
        continue;
      }
      throw await this.errorFrom(res);
    }
  }

  private usageFrom(u: unknown, fallbackIn: number, fallbackOut: number): TokenUsage {
    const x = (u ?? {}) as { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
    const inputTokens = Number(x.prompt_tokens ?? x.input_tokens);
    const outputTokens = Number(x.completion_tokens ?? x.output_tokens);
    return {
      inputTokens: Number.isFinite(inputTokens) ? inputTokens : fallbackIn,
      outputTokens: Number.isFinite(outputTokens) ? outputTokens : fallbackOut,
    };
  }

  private static contentText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('');
    }
    return '';
  }

  private promptTokens(req: CompletionRequest): number {
    return estimateTokens(req.messages.map(messageText).join('\n'));
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const { signal, timeout } = this.signalFor(req.signal);
    try {
      const res = await this.post('/chat/completions', this.baseBody(req), signal);
      let data: { choices?: { message?: { content?: unknown } }[]; usage?: unknown; model?: string; error?: unknown };
      try {
        data = (await res.json()) as typeof data;
      } catch {
        throw new ProviderError('The AI service sent a reply that was not JSON.', 502);
      }
      if (data.error) throw new ProviderError(`The AI service reported an error: ${redactSecrets(JSON.stringify(data.error).slice(0, 300), this.apiKey)}`, 502);
      const text = stripThinking(OpenAiProvider.contentText(data.choices?.[0]?.message?.content));
      return {
        text,
        usage: this.usageFrom(data.usage, this.promptTokens(req), estimateTokens(text)),
        model: typeof data.model === 'string' && data.model ? data.model : this.model,
      };
    } catch (err) {
      throw this.toProviderError(err, timeout, req.signal);
    }
  }

  async *stream(req: CompletionRequest): AsyncIterable<StreamChunk> {
    const { signal, timeout } = this.signalFor(req.signal);
    let res: Response;
    try {
      const body: Body = { ...this.baseBody(req), stream: true, stream_options: { include_usage: true } };
      res = await this.post('/chat/completions', body, signal);
    } catch (err) {
      throw this.toProviderError(err, timeout, req.signal);
    }

    // Some servers ignore stream:true and answer with one JSON completion.
    const ctype = res.headers.get('content-type') ?? '';
    if (!ctype.includes('text/event-stream') && ctype.includes('application/json')) {
      let data: { choices?: { message?: { content?: unknown } }[]; usage?: unknown; model?: string };
      try { data = (await res.json()) as typeof data; } catch (err) { throw this.toProviderError(err, timeout, req.signal); }
      const text = stripThinking(OpenAiProvider.contentText(data.choices?.[0]?.message?.content));
      if (text) yield { type: 'delta', text };
      yield { type: 'done', result: { text, usage: this.usageFrom(data.usage, this.promptTokens(req), estimateTokens(text)), model: data.model || this.model } };
      return;
    }

    if (!res.body) throw new ProviderError('The AI service sent an empty stream.', 502);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let full = '';
    let usage: unknown = null;
    let model = this.model;
    let finished = false;
    const think = new ThinkFilter();
    try {
      while (!finished) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (err) {
          throw this.toProviderError(err, timeout, req.signal);
        }
        if (chunk.done) {
          buf += decoder.decode();
          buf += '\n';
        } else {
          buf += decoder.decode(chunk.value, { stream: true });
        }
        let nl: number;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue; // comments, event:, id:, blank lines
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === '[DONE]') { finished = true; break; }
          let obj: { choices?: { delta?: { content?: unknown } }[]; usage?: unknown; model?: string; error?: unknown };
          try { obj = JSON.parse(payload) as typeof obj; } catch { continue; }
          if (obj.error) {
            throw new ProviderError(`The AI service reported an error: ${redactSecrets(JSON.stringify(obj.error).slice(0, 300), this.apiKey)}`, 502);
          }
          if (typeof obj.model === 'string' && obj.model) model = obj.model;
          if (obj.usage) usage = obj.usage;
          const delta = think.push(OpenAiProvider.contentText(obj.choices?.[0]?.delta?.content));
          if (delta) {
            full += delta;
            yield { type: 'delta', text: delta };
          }
        }
        if (chunk.done) finished = true;
      }
      const tail = think.flush();
      if (tail) { full += tail; yield { type: 'delta', text: tail }; }
    } finally {
      reader.cancel().catch(() => undefined);
    }
    yield { type: 'done', result: { text: full, usage: this.usageFrom(usage, this.promptTokens(req), estimateTokens(full)), model } };
  }

  private async speakImpl(ttsModel: string, text: string, voice: string, speed: number, outer?: AbortSignal): Promise<{ audio: Buffer; mime: string }> {
    const { signal, timeout } = this.signalFor(outer);
    try {
      const res = await this.post('/audio/speech', { model: ttsModel, input: text, voice, speed, response_format: 'mp3' }, signal);
      const audio = Buffer.from(await res.arrayBuffer());
      const mime = (res.headers.get('content-type') ?? 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
      return { audio, mime };
    } catch (err) {
      throw this.toProviderError(err, timeout, outer);
    }
  }
}
