// An AiProvider backed by the owner's own command-line AI tool (Claude Code, Codex, Grok CLI).
// Each call runs the tool once in a fresh, empty temp directory with Stashify's secrets removed
// from its environment. No tools, no images, no token streaming: the answer arrives whole.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliEngine } from '../../../../shared/aiEngine';
import type { AiProvider, CompletionRequest, CompletionResult, StreamChunk } from '../types';
import { ProviderError } from '../types';
import { ENGINE_SPECS, GROK_MAX_PROMPT_BYTES, looksLikeAuthError } from './engines';
import { scrubEnv } from './env';
import { cliLimiter, type RunLimiter } from './limiter';
import { flattenMessages } from './prompt';
import { CliRunError, runCli, CLI_MAX_OUTPUT_BYTES } from './run';

export const DEFAULT_CLI_TIMEOUT_MS = 120_000;

export interface CliProviderOptions {
  engine: CliEngine;
  /** The command to run (CLAUDE_BIN / CODEX_BIN / GROK_BIN or the default name). */
  bin: string;
  model?: string | null;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Defaults to the server-wide limiter (2 runs at a time). */
  limiter?: RunLimiter;
  /** Defaults to process.env; secrets are removed either way. */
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

export class CliProvider implements AiProvider {
  readonly name: CliEngine;
  readonly model: string;
  readonly vision = false;
  readonly tools = false;
  private readonly opts: CliProviderOptions;

  constructor(opts: CliProviderOptions) {
    this.opts = opts;
    this.name = opts.engine;
    this.model = opts.model?.trim() || ENGINE_SPECS[opts.engine].label;
  }

  private get label(): string {
    return ENGINE_SPECS[this.opts.engine].label;
  }

  private fail(message: string, status = 502): ProviderError {
    return new ProviderError(message, status);
  }

  private signInError(): ProviderError {
    return this.fail(`Sign in to ${this.label} in a terminal on the server first.`, 401);
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const spec = ENGINE_SPECS[this.opts.engine];
    const prompt = flattenMessages(req.messages, req.json);
    if (spec.promptVia === 'arg' && Buffer.byteLength(prompt, 'utf8') > GROK_MAX_PROMPT_BYTES) {
      throw this.fail(`This request is too long for ${this.label}, which takes the prompt as a command-line argument. Try a shorter note or another engine.`, 413);
    }
    const limiter = this.opts.limiter ?? cliLimiter;
    const release = await limiter.acquire(req.signal);
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), 'stashify-cli-'));
      const outFile = join(dir, 'answer.txt');
      const model = this.opts.model?.trim() || null;
      let result;
      try {
        result = await runCli({
          bin: this.opts.bin,
          args: spec.args({ model, prompt, cwd: dir, outFile }),
          stdin: spec.promptVia === 'stdin' ? prompt : '',
          cwd: dir,
          env: scrubEnv(this.opts.env ?? process.env),
          timeoutMs: this.opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
          signal: req.signal,
          maxOutputBytes: this.opts.maxOutputBytes ?? CLI_MAX_OUTPUT_BYTES,
        });
      } catch (e) {
        throw this.runFailure(e);
      }
      let outText: string | null = null;
      try {
        const t = await readFile(outFile, 'utf8');
        outText = t.trim() ? t : null;
      } catch { /* the tool wrote no file */ }

      const parsed = spec.parse(result.stdout, outText);
      if (result.code !== 0 || parsed.error) {
        const said = [parsed.error ?? '', result.stderr, result.code !== 0 ? result.stdout.slice(-2000) : ''].join('\n');
        if (looksLikeAuthError(said)) throw this.signInError();
        // A failed exit explains itself on stderr; a clean exit with an error result, in its JSON.
        const detail = sanitizeDetail(result.code !== 0 && result.stderr.trim() ? result.stderr : parsed.error ?? '');
        const how = result.code !== 0 ? ` (exit code ${result.code ?? result.signal ?? '?'})` : '';
        throw this.fail(`${this.label} stopped with an error${how}.${detail ? ` It said: ${detail}` : ''}`);
      }
      const text = parsed.text.trim();
      if (!text) throw this.fail(`${this.label} gave an empty answer.`);
      return {
        text,
        model: parsed.model ?? this.model,
        usage: parsed.usage ?? { inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(text) },
        finishReason: 'stop',
      };
    } finally {
      release();
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private runFailure(e: unknown): ProviderError {
    if (!(e instanceof CliRunError)) return this.fail(`${this.label} could not be started.`);
    switch (e.kind) {
      case 'not_found': return this.fail(`${this.label} is not installed on this server, or not on its PATH.`, 503);
      case 'not_executable': return this.fail(`${this.label} is on this server but can't be run.`, 503);
      case 'timeout': return this.fail(`${this.label} took too long to answer.`, 504);
      case 'aborted': return this.fail('The AI request was cancelled.', 499);
      case 'too_much_output': return this.fail(`${this.label} wrote more output than this server accepts.`);
      default: return this.fail(`${this.label} could not be started.`);
    }
  }

  async *stream(req: CompletionRequest): AsyncIterable<StreamChunk> {
    const result = await this.complete(req);
    if (req.signal?.aborted) throw new ProviderError('The AI request was cancelled.', 499);
    yield { type: 'delta', text: result.text };
    yield { type: 'done', result };
  }
}
