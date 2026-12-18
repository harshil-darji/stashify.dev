// An AiProvider backed by the owner's own command-line AI tool, run through one of the harness
// adapters vendored from Plush (server/ai/harness). Each call is one text-only turn: no tools,
// no MCP servers, no saved session, a fresh empty temp directory as the working directory and
// Stashify's secrets removed from the tool's environment. Any attempt to use a tool, or any
// permission request, ends the turn. Text streams as the tool writes it.
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliEngine } from '../../../../shared/aiEngine';
import { APP_NAME } from '../../../../shared/brand';
import type { HarnessAdapter, TurnInput } from '../../harness';
import type { AiProvider, CompletionRequest, CompletionResult, StreamChunk } from '../types';
import { ProviderError, type ProviderErrorInfo } from '../types';
import { cliEntry, cliEnv, looksLikeAuthError, type CliSetup } from './engines';
import { scrubEnv } from './env';
import { cliLimiter, type RunLimiter } from './limiter';
import { flattenMessages } from './prompt';
import { cliWebSearch } from './search';
import type { RawResult } from '../../../search/normalize';

export const DEFAULT_CLI_TIMEOUT_MS = 120_000;
/** The most answer text one turn may produce. */
export const CLI_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface CliProviderOptions {
  engine: CliEngine;
  /** The tool's plain-text name, for messages. */
  label: string;
  adapter: HarnessAdapter;
  model?: string | null;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Defaults to the server-wide limiter (2 runs at a time). */
  limiter?: RunLimiter;
  /** The environment for the turn; secrets are removed either way. */
  env?: NodeJS.ProcessEnv;
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/**
 * One short line that is safe to show: no ANSI codes, no paths from the home directory or
 * elsewhere on disk, no long token-like strings, at most 160 characters.
 */
export function sanitizeDetail(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  const noAnsi = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const lines = noAnsi.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let line = lines[lines.length - 1];
  if (!line) return null;
  const home = homedir();
  if (home && home.length > 1) line = line.split(home).join('~');
  line = line
    .replace(/(?:~|\.{0,2})?(?:\/[\w.@+-]+){2,}\/?/g, '…')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '…')
    .replace(/\b(?:sk|rk|pk|xai)-[A-Za-z0-9_*.-]{6,}/gi, '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b[A-Za-z0-9_\-+/=]{32,}\b/g, '[redacted]');
  if (line.length > 160) line = `${line.slice(0, 157)}…`;
  return line;
}

type Stop = 'timeout' | 'aborted' | 'too_much_output' | 'tool';

export class CliProvider implements AiProvider {
  readonly name: CliEngine;
  readonly model: string;
  readonly vision = false;
  readonly tools = false;
  private readonly opts: CliProviderOptions;

  constructor(opts: CliProviderOptions) {
    this.opts = opts;
    this.name = opts.engine;
    this.model = opts.model?.trim() || opts.label;
  }

  /** The tool's plain-text name ("Claude Code"), also shown in error details. */
  get label(): string {
    return this.opts.label;
  }

  /** True when the tool has its own web search that a search turn can use (Claude Code, Codex). */
  get canSearchWeb(): boolean {
    return this.opts.adapter.webSearch === true;
  }

  /**
   * One separate web search turn (search.ts): only the tool's web search is allowed, and the
   * answer is raw results for server/search to clean. Throws ProviderError on any failure.
   */
  searchWeb(query: string, o: { limit: number; signal?: AbortSignal; timeoutMs?: number }): Promise<RawResult[]> {
    return cliWebSearch({
      adapter: this.opts.adapter,
      label: this.label,
      query,
      limit: o.limit,
      model: this.opts.model,
      signal: o.signal,
      timeoutMs: o.timeoutMs ?? this.opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
      limiter: this.opts.limiter,
      env: this.opts.env,
    });
  }

  private fail(message: string, status = 502, info?: ProviderErrorInfo): ProviderError {
    return new ProviderError(message, status, info);
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    let result: CompletionResult | null = null;
    for await (const ch of this.run(req, false)) if (ch.type === 'done') result = ch.result;
    if (!result) throw this.fail(`${this.label} gave an empty answer.`, 502, { code: 'bad_reply' });
    return result;
  }

  stream(req: CompletionRequest): AsyncIterable<StreamChunk> {
    return this.run(req, true);
  }

  private async *run(req: CompletionRequest, live: boolean): AsyncGenerator<StreamChunk> {
    const prompt = flattenMessages(req.messages, req.json);
    const limiter = this.opts.limiter ?? cliLimiter;
    const release = await limiter.acquire(req.signal);
    const ac = new AbortController();
    let stop: Stop | null = null;
    const halt = (why: Stop) => {
      if (!stop) stop = why;
      ac.abort();
    };
    const onAbort = () => halt('aborted');
    if (req.signal?.aborted) onAbort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => halt('timeout'), this.opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS);
    const max = this.opts.maxOutputBytes ?? CLI_MAX_OUTPUT_BYTES;
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), 'stashify-cli-'));
      const model = this.opts.model?.trim() || null;
      const input: TurnInput = {
        textOnly: true,
        ephemeral: true,
        bot: { id: 'stashify', instructions: '', model, effort: null },
        prompt,
        sessionId: null,
        cwd: dir,
        signal: ac.signal,
        env: scrubEnv(this.opts.env ?? process.env),
        // Text only: every permission request is refused, and every question goes unanswered.
        decide: () => 'reject',
        ask: async () => null,
      };
      let streamed = '';
      let final: string | null = null;
      let revisable = !live;
      let failure: string | null = null;
      let finished = false;
      for await (const ev of this.opts.adapter.runTurn(input)) {
        if (ev.type === 'text.revisable') {
          // Replacement text may follow: hold the answer back until the turn ends.
          revisable = true;
        } else if (ev.type === 'text.delta') {
          streamed += ev.text;
          if (Buffer.byteLength(streamed, 'utf8') > max) { halt('too_much_output'); break; }
          if (!revisable) yield { type: 'delta', text: ev.text };
        } else if (ev.type === 'text.done') {
          final = ev.text;
          if (Buffer.byteLength(final, 'utf8') > max) { halt('too_much_output'); break; }
        } else if (ev.type === 'tool.started' || ev.type === 'tool.finished' || ev.type === 'permission.request') {
          halt('tool');
          break;
        } else if (ev.type === 'error' || ev.type === 'cancelled') {
          failure = ev.message;
          break;
        } else if (ev.type === 'done') {
          finished = true;
          break;
        }
      }
      if (stop) throw this.stopped(stop);
      if (failure !== null || !finished) throw this.failed(failure ?? '');
      const text = (final ?? streamed).trim();
      if (!text) throw this.fail(`${this.label} gave an empty answer.`, 502, { code: 'bad_reply' });
      if (live && !revisable && final !== null && final !== streamed && final.startsWith(streamed)) {
        yield { type: 'delta', text: final.slice(streamed.length) };
      } else if (live && revisable) {
        yield { type: 'delta', text: final ?? streamed };
      }
      yield {
        type: 'done',
        result: {
          text,
          model: this.model,
          usage: { inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(text) },
          finishReason: 'stop',
        },
      };
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      ac.abort();
      release();
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private stopped(why: Stop): ProviderError {
    switch (why) {
      case 'timeout': return this.fail(`${this.label} took too long to answer.`, 504, { code: 'timeout' });
      case 'aborted': return this.fail('The AI request was cancelled.', 499, { code: 'aborted' });
      case 'too_much_output': return this.fail(`${this.label} wrote more output than this server accepts.`, 502, { code: 'too_large' });
      case 'tool': return this.fail(`${this.label} tried to use a tool. ${APP_NAME} only takes text answers from it, so it stopped the answer.`, 502, { code: 'tool_use' });
    }
  }

  private failed(said: string): ProviderError {
    // The tool's own words go to the owner's error details (redacted there); the message stays short.
    const raw = said.slice(-4000) || undefined;
    if (/\bENOENT\b/.test(said)) return this.fail(`${this.label} is not installed on this server, or not on its PATH.`, 503, { code: 'cli_missing', raw });
    if (/\bEACCES\b/.test(said)) return this.fail(`${this.label} is on this server but can't be run.`, 503, { code: 'cli_missing', raw });
    if (looksLikeAuthError(said)) return this.fail(`Sign in to ${this.label} in a terminal on the server first.`, 401, { code: 'cli_signed_out', raw });
    const detail = sanitizeDetail(said);
    return this.fail(`${this.label} stopped with an error.${detail ? ` It said: ${detail}` : ''}`, 502, { raw });
  }
}

export interface CliProviderSetup extends CliSetup {
  model?: string | null;
  timeoutMs?: number;
  maxOutputBytes?: number;
  limiter?: RunLimiter;
}

/** A provider for one engine id, or null when this server has no such tool. */
export function createCliProvider(engine: CliEngine, setup: CliProviderSetup = {}): CliProvider | null {
  const entry = cliEntry(engine, setup);
  if (!entry) return null;
  return new CliProvider({
    engine,
    label: entry.name,
    adapter: entry.adapter,
    model: setup.model,
    timeoutMs: setup.timeoutMs,
    maxOutputBytes: setup.maxOutputBytes,
    limiter: setup.limiter,
    env: cliEnv(setup),
  });
}
