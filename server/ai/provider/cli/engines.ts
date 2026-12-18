// How each command-line tool is called and how its answer is read. The prompt never goes
// through a shell. None of these calls log in, read credential files or pass tokens around:
// the tool finds the owner's own sign-in itself.
import { CLI_ENGINE_LABELS, type CliEngine } from '../../../../shared/aiEngine';
import type { TokenUsage } from '../types';

/** The prompt is a command-line argument for grok; keep it well under the OS argument limit. */
export const GROK_MAX_PROMPT_BYTES = 100 * 1024;

export interface ArgsInput {
  model: string | null;
  prompt: string;
  /** The fresh, empty working directory for this run. */
  cwd: string;
  /** A file inside cwd the tool may write its final message to. */
  outFile: string;
}

export interface ParsedAnswer {
  text: string;
  usage?: TokenUsage;
  model?: string;
  /** The tool said the run failed (with this text, before sanitizing). */
  error?: string;
}

export interface EngineSpec {
  id: CliEngine;
  label: string;
  promptVia: 'stdin' | 'arg';
  args(i: ArgsInput): string[];
  /** Read the answer from stdout (and the -o file where the tool writes one). */
  parse(stdout: string, outFileText: string | null): ParsedAnswer;
}

/** The last complete JSON object in a tool's stdout: the whole thing, or its last JSON line. */
export function lastJsonObject(stdout: string): Record<string, unknown> | null {
  const whole = stdout.trim();
  const tryParse = (s: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const all = tryParse(whole);
  if (all) return all;
  const lines = whole.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l.startsWith('{')) continue;
    const v = tryParse(l);
    if (v) return v;
  }
  return null;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function usageFrom(u: unknown): TokenUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  const input = num(o.input_tokens) + num(o.cache_creation_input_tokens) + num(o.cache_read_input_tokens) + num(o.prompt_tokens) + num(o.inputTokens);
  const output = num(o.output_tokens) + num(o.completion_tokens) + num(o.outputTokens);
  if (!input && !output) return undefined;
  return { inputTokens: input, outputTokens: output };
}

/** A string from the first of these fields that holds one (also message.content / content[].text). */
function textField(o: Record<string, unknown>, fields: string[]): string | null {
  for (const f of fields) {
    const v = o[f];
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = textField(v as Record<string, unknown>, ['content', 'text']);
      if (inner !== null) return inner;
    }
    if (Array.isArray(v)) {
      const parts = v
        .map((p) => (typeof p === 'string' ? p : p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
        .filter(Boolean);
      if (parts.length) return parts.join('');
    }
  }
  return null;
}

function errorFrom(o: Record<string, unknown>, text: string | null): string | undefined {
  if (o.is_error === true || (typeof o.subtype === 'string' && o.subtype.startsWith('error'))) {
    return text ?? (typeof o.subtype === 'string' ? o.subtype : 'error');
  }
  const e = o.error;
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object') return textField(e as Record<string, unknown>, ['message', 'error']) ?? 'error';
  return undefined;
}

const claude: EngineSpec = {
  id: 'claude_cli',
  label: CLI_ENGINE_LABELS.claude_cli,
  promptVia: 'stdin',
  args: ({ model }) => [
    '-p',
    '--output-format', 'json',
    '--tools', '',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
  ],
  parse(stdout) {
    const o = lastJsonObject(stdout);
    if (!o) return { text: '', error: 'unreadable output' };
    const text = typeof o.result === 'string' ? o.result : null;
    const error = errorFrom(o, text);
    if (error) return { text: '', error };
    const modelUsage = o.modelUsage && typeof o.modelUsage === 'object' ? Object.keys(o.modelUsage as object)[0] : undefined;
    return { text: text ?? '', usage: usageFrom(o.usage), model: modelUsage };
  },
};

const codex: EngineSpec = {
  id: 'codex_cli',
  label: CLI_ENGINE_LABELS.codex_cli,
  promptVia: 'stdin',
  args: ({ model, outFile }) => [
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox', 'read-only',
    '-c', 'features.shell_tool=false',
    '-c', 'features.unified_exec=false',
    '-o', outFile,
    ...(model ? ['-m', model] : []),
    '-',
  ],
  parse(_stdout, outFileText) {
    // The final message is what codex wrote to the -o file; stdout carries progress.
    if (outFileText === null) return { text: '', error: 'no final message' };
    return { text: outFileText };
  },
};

const grok: EngineSpec = {
  id: 'grok_cli',
  label: CLI_ENGINE_LABELS.grok_cli,
  promptVia: 'arg',
  args: ({ model, prompt, cwd }) => [
    '--no-auto-update',
    '-p', prompt,
    '--output-format', 'json',
    '--tools', '',
    '--cwd', cwd,
    ...(model ? ['-m', model] : []),
  ],
  parse(stdout) {
    const o = lastJsonObject(stdout);
    if (!o) return { text: stdout.trim() };
    const text = textField(o, ['result', 'text', 'content', 'message', 'response', 'output', 'answer']);
    const error = errorFrom(o, text);
    if (error) return { text: '', error };
    if (text === null) return { text: stdout.trim() };
    return { text, usage: usageFrom(o.usage), model: typeof o.model === 'string' ? o.model : undefined };
  },
};

export const ENGINE_SPECS: Record<CliEngine, EngineSpec> = { claude_cli: claude, codex_cli: codex, grok_cli: grok };

const AUTH_RE = /not (?:logged|signed) in|please (?:run|use) [^\n]{0,30}login|\/login\b|\blog ?in (?:first|again|required)|login required|unauthori[sz]ed|authenticat(?:e|ion) (?:failed|required|error)|invalid (?:api key|credentials|token)|\b401\b|(?:token|session|credentials?) (?:has |have )?expired|no (?:credentials|auth(?:entication)?) (?:found|configured)/i;

/** True when a failed run's text reads as "you need to sign in". */
export function looksLikeAuthError(text: string): boolean {
  return AUTH_RE.test(text);
}
