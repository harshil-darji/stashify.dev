// The command-line AI provider against a fake CLI (tests/fixtures/fake-ai-cli.mjs): argument
// lists, stdin vs argument prompts, the -o file, JSON and plain parsing, size refusal, timeout,
// abort, output cap, environment scrubbing, sign-in errors and the concurrency limit.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CliProvider, RunLimiter, ENGINE_SPECS, GROK_MAX_PROMPT_BYTES, CLI_JSON_LINE, CLI_IMAGE_PLACEHOLDER,
  flattenMessages, lastJsonObject, looksLikeAuthError, sanitizeDetail, scrubEnv, isStashifySecret, detectCli, cleanVersion,
} from '../../server/ai/provider/cli';
import { ProviderError, type CompletionRequest } from '../../server/ai/provider/types';
import { parseModelJson } from '../../server/ai/provider/json';
import type { CliEngine } from '../../shared/aiEngine';

const FAKE = resolve(__dirname, '../fixtures/fake-ai-cli.mjs');

let dir: string;
let logFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-test-'));
  logFile = join(dir, 'log.jsonl');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

interface LogLine { tool: string; argv: string[]; cwd: string; cwdEntries: string[]; stdin: string; secrets: string[]; pid: number; started: number; ended: number; childPid?: number }
const logs = (): LogLine[] => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine) : []);

function provider(engine: CliEngine, env: Record<string, string> = {}, extra: Partial<ConstructorParameters<typeof CliProvider>[0]> = {}): CliProvider {
  return new CliProvider({
    engine,
    bin: FAKE,
    limiter: new RunLimiter(2),
    env: { ...process.env, FAKE_CLI_LOG: logFile, ...env },
    ...extra,
  });
}

const ask = (text: string, json = false): CompletionRequest => ({ messages: [{ role: 'user', content: text }], json });

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderError);
    return e as ProviderError;
  }
  throw new Error('expected a failure');
}

describe('argument lists', () => {
  const input = { model: null, prompt: 'PROMPT', cwd: '/tmp/x', outFile: '/tmp/x/answer.txt' };

  it('claude: print mode, JSON output, no tools, prompt on stdin', () => {
    expect(ENGINE_SPECS.claude_cli.args(input)).toEqual(['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence']);
    expect(ENGINE_SPECS.claude_cli.args({ ...input, model: 'sonnet' }).slice(-2)).toEqual(['--model', 'sonnet']);
    expect(ENGINE_SPECS.claude_cli.promptVia).toBe('stdin');
  });

  it('codex: exec, read-only sandbox, shell tools off, -o file, prompt from stdin', () => {
    expect(ENGINE_SPECS.codex_cli.args(input)).toEqual([
      'exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
      '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false', '-o', '/tmp/x/answer.txt', '-',
    ]);
    expect(ENGINE_SPECS.codex_cli.args({ ...input, model: 'gpt-5' })).toEqual(expect.arrayContaining(['-m', 'gpt-5']));
    expect(ENGINE_SPECS.codex_cli.args({ ...input, model: 'gpt-5' }).at(-1)).toBe('-');
  });

  it('grok: prompt as an argument, JSON output, no tools, its own cwd', () => {
    expect(ENGINE_SPECS.grok_cli.args(input)).toEqual(['--no-auto-update', '-p', 'PROMPT', '--output-format', 'json', '--tools', '', '--cwd', '/tmp/x']);
    expect(ENGINE_SPECS.grok_cli.args({ ...input, model: 'grok-4' }).slice(-2)).toEqual(['-m', 'grok-4']);
    expect(ENGINE_SPECS.grok_cli.promptVia).toBe('arg');
  });
});

describe('prompt flattening', () => {
  it('puts system first, passes a lone user message as is, and adds the JSON line in JSON mode', () => {
    const p = flattenMessages([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello' }], true);
    expect(p).toBe(`Be brief.\n\nHello\n\n${CLI_JSON_LINE}`);
  });

  it('labels a multi-turn transcript and drops images with a placeholder', () => {
    const p = flattenMessages([
      { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
      { role: 'assistant', content: 'Nice.' },
      { role: 'user', content: 'And now?' },
    ], false);
    expect(p).toContain('### User\nLook\n' + CLI_IMAGE_PLACEHOLDER);
    expect(p).toContain('### Assistant\nNice.');
    expect(p.indexOf('And now?')).toBeGreaterThan(p.indexOf('Nice.'));
    expect(p).not.toContain('base64');
    expect(p).not.toContain(CLI_JSON_LINE);
  });
});

describe('parsing', () => {
  it('reads the last JSON object of stdout', () => {
    expect(lastJsonObject('noise\n{"a":1}\n{"b":2}\n')).toEqual({ b: 2 });
    expect(lastJsonObject('{"a":\n 1}')).toEqual({ a: 1 });
    expect(lastJsonObject('plain text')).toBeNull();
  });

  it('grok: looks through result/text/content/message, falls back to plain stdout', () => {
    const g = ENGINE_SPECS.grok_cli;
    expect(g.parse('{"result":"r"}', null).text).toBe('r');
    expect(g.parse('{"message":{"content":"m"}}', null).text).toBe('m');
    expect(g.parse('{"content":[{"text":"a"},{"text":"b"}]}', null).text).toBe('ab');
    expect(g.parse('just words\n', null).text).toBe('just words');
    expect(g.parse('{"sessionId":"x"}', null).text).toBe('{"sessionId":"x"}');
    expect(g.parse('{"error":{"message":"bad"}}', null).error).toBe('bad');
  });

  it('claude: result text, usage with cache tokens, and is_error', () => {
    const c = ENGINE_SPECS.claude_cli;
    const ok = c.parse('{"result":"hi","usage":{"input_tokens":3,"cache_read_input_tokens":2,"output_tokens":1}}', null);
    expect(ok).toEqual({ text: 'hi', usage: { inputTokens: 5, outputTokens: 1 }, model: undefined });
    expect(c.parse('{"is_error":true,"result":"nope"}', null).error).toBe('nope');
  });

  it('spots sign-in errors', () => {
    for (const s of ['Not logged in · Please run /login', 'Error: not signed in', '401 Unauthorized', 'Please run `codex login`', 'Your token has expired']) {
      expect(looksLikeAuthError(s), s).toBe(true);
    }
    expect(looksLikeAuthError('model not found')).toBe(false);
  });

  it('sanitizes details: last line, no paths, no tokens, short', () => {
    const d = sanitizeDetail('first\nerror: could not read /home/ada/.config/x/auth.json with sk-abcdefghijklmnop\n')!;
    expect(d).not.toMatch(/home|ada|auth\.json|sk-abc/);
    expect(d).toContain('error: could not read');
    expect(sanitizeDetail('x'.repeat(500))!.length).toBeLessThanOrEqual(160);
    expect(sanitizeDetail('\n  \n')).toBeNull();
  });
});

describe('environment', () => {
  it('drops Stashify secrets and keeps the rest', () => {
    const out = scrubEnv({ HOME: '/h', PATH: '/bin', SEALING_KEY: 'k', SESSION_SECRET: 's', OWNER_SETUP_TOKEN: 't', OPENAI_API_KEY: 'o', GOOGLE_CLIENT_SECRET: 'g', SMTP_PASS: 'p', BRAVE_API_KEY: 'b', XAI_API_KEY: 'x' });
    expect(out).toEqual({ HOME: '/h', PATH: '/bin', XAI_API_KEY: 'x' });
    expect(isStashifySecret('smtp_user')).toBe(true);
  });

  it('the tool never sees them', async () => {
    const p = provider('claude_cli', { SEALING_KEY: 'k', SESSION_SECRET: 's', OWNER_SETUP_TOKEN: 't', OPENAI_API_KEY: 'o', GOOGLE_CLIENT_SECRET: 'g', GOOGLE_CLIENT_ID: 'i', SMTP_PASS: 'p', SMTP_USER: 'u', BRAVE_API_KEY: 'b' });
    await p.complete(ask('hi'));
    expect(logs()[0].secrets).toEqual([]);
  });
});

describe('running each engine', () => {
  it('claude: prompt on stdin, JSON result and usage, fresh empty cwd removed afterwards', async () => {
    const r = await provider('claude_cli').complete(ask('Reply with OK', true));
    expect(r.text).toBe('OK');
    expect(r.usage).toEqual({ inputTokens: 15, outputTokens: 3 });
    expect(r.model).toBe('fake-model-1');
    const [l] = logs();
    expect(l.tool).toBe('claude');
    expect(l.stdin).toBe(`Reply with OK\n\n${CLI_JSON_LINE}`);
    expect(l.cwdEntries).toEqual([]);
    expect(l.cwd).toContain('stashify-cli-');
    expect(existsSync(l.cwd)).toBe(false);
  });

  it('passes the model', async () => {
    await provider('claude_cli', {}, { model: 'sonnet' }).complete(ask('hi'));
    expect(logs()[0].argv.slice(-2)).toEqual(['--model', 'sonnet']);
  });

  it('codex: reads the final message from the -o file', async () => {
    const r = await provider('codex_cli', { FAKE_CLI_REPLY: 'from the file' }).complete(ask('hi'));
    expect(r.text).toBe('from the file');
    const [l] = logs();
    expect(l.tool).toBe('codex');
    expect(l.stdin).toBe('hi');
    expect(l.argv[l.argv.indexOf('-o') + 1].startsWith(l.cwd)).toBe(true);
  });

  it('grok: prompt as an argument, stdin empty, JSON or plain output', async () => {
    const r = await provider('grok_cli', { FAKE_CLI_REPLY: 'G' }).complete(ask('Hello grok'));
    expect(r.text).toBe('G');
    expect(r.usage).toEqual({ inputTokens: 11, outputTokens: 2 });
    const [l] = logs();
    expect(l.stdin).toBe('');
    expect(l.argv[l.argv.indexOf('-p') + 1]).toBe('Hello grok');
    expect(l.argv[l.argv.indexOf('--cwd') + 1]).toBe(l.cwd);
    const plain = await provider('grok_cli', { FAKE_CLI_BEHAVIOR: 'plain', FAKE_CLI_REPLY: 'plain words' }).complete(ask('x'));
    expect(plain.text).toBe('plain words');
  });

  it('JSON mode replies parse with the defensive parser', async () => {
    const r = await provider('claude_cli', { FAKE_CLI_REPLY: 'Sure! ```json\n{"say": false,}\n```' }).complete(ask('x', true));
    expect(parseModelJson(r.text)).toEqual({ say: false });
  });

  it('refuses an oversized grok prompt without running it', async () => {
    const e = await failure(provider('grok_cli').complete(ask('a'.repeat(GROK_MAX_PROMPT_BYTES + 1))));
    expect(e.message).toMatch(/too long for Grok CLI/);
    expect(logs()).toHaveLength(0);
  });

  it('stream() yields the whole answer once, then done', async () => {
    const chunks = [];
    for await (const c of provider('claude_cli', { FAKE_CLI_REPLY: 'whole' }).stream(ask('x'))) chunks.push(c);
    expect(chunks.map((c) => c.type)).toEqual(['delta', 'done']);
    expect(chunks[0]).toEqual({ type: 'delta', text: 'whole' });
  });

  it('offers no tools and no vision', () => {
    const p = provider('claude_cli');
    expect(p.tools).toBe(false);
    expect(p.vision).toBe(false);
    expect(p.name).toBe('claude_cli');
  });
});

describe('failures', () => {
  it('sign-in errors ask the owner to sign in in a terminal', async () => {
    const claude = await failure(provider('claude_cli', { FAKE_CLI_BEHAVIOR: 'auth' }).complete(ask('x')));
    expect(claude.message).toBe('Sign in to Claude Code in a terminal on the server first.');
    const codex = await failure(provider('codex_cli', { FAKE_CLI_BEHAVIOR: 'auth' }).complete(ask('x')));
    expect(codex.message).toBe('Sign in to Codex in a terminal on the server first.');
    const grok = await failure(provider('grok_cli', { FAKE_CLI_BEHAVIOR: 'auth' }).complete(ask('x')));
    expect(grok.message).toBe('Sign in to Grok CLI in a terminal on the server first.');
  });

  it('other errors are short and never dump stdout or home paths', async () => {
    const e = await failure(provider('claude_cli', { FAKE_CLI_BEHAVIOR: 'fail' }).complete(ask('x')));
    expect(e.message).toMatch(/^Claude Code stopped with an error \(exit code 3\)\. It said: error: model "nope" not found/);
    expect(e.message).not.toContain('private stdout');
    expect(e.message).not.toContain(process.env.HOME ?? '/nonexistent');
    expect(e.message).not.toContain('settings.json');
    const j = await failure(provider('claude_cli', { FAKE_CLI_BEHAVIOR: 'jsonerror' }).complete(ask('x')));
    expect(j.message).toBe('Claude Code stopped with an error. It said: Overloaded, try later');
  });

  it('a missing binary says so', async () => {
    const e = await failure(new CliProvider({ engine: 'codex_cli', bin: join(dir, 'no-such-codex') }).complete(ask('x')));
    expect(e.message).toBe('Codex is not installed on this server, or not on its PATH.');
  });

  it('a timeout kills the tool and everything it started', async () => {
    const t0 = Date.now();
    const e = await failure(provider('claude_cli', { FAKE_CLI_BEHAVIOR: 'child', FAKE_CLI_SLEEP_MS: '20000' }, { timeoutMs: 400 }).complete(ask('x')));
    expect(e.message).toBe('Claude Code took too long to answer.');
    expect(Date.now() - t0).toBeLessThan(5000);
    const [l] = logs();
    expect(alive(l.pid)).toBe(false);
    await expect.poll(() => alive(l.childPid!), { timeout: 3000 }).toBe(false);
    expect(existsSync(l.cwd)).toBe(false);
  });

  it('an abort kills the tool', async () => {
    const ac = new AbortController();
    const run = provider('codex_cli', { FAKE_CLI_BEHAVIOR: 'child', FAKE_CLI_SLEEP_MS: '20000' }).complete({ ...ask('x'), signal: ac.signal });
    await expect.poll(() => logs().length, { timeout: 5000 }).toBe(1);
    ac.abort();
    const e = await failure(run);
    expect(e.status).toBe(499);
    const [l] = logs();
    await expect.poll(() => alive(l.pid), { timeout: 3000 }).toBe(false);
    await expect.poll(() => alive(l.childPid!), { timeout: 3000 }).toBe(false);
  });

  it('caps captured output', async () => {
    const e = await failure(provider('claude_cli', { FAKE_CLI_BEHAVIOR: 'flood' }, { maxOutputBytes: 256 * 1024 }).complete(ask('x')));
    expect(e.message).toBe('Claude Code wrote more output than this server accepts.');
  });
});

describe('concurrency', () => {
  it('runs at most two at a time; the rest wait', async () => {
    const limiter = new RunLimiter(2);
    const env = { FAKE_CLI_DELAY_MS: '400' };
    const ps = [1, 2, 3, 4].map(() => provider('claude_cli', env, { limiter }).complete(ask('x')));
    await Promise.all(ps);
    const ls = logs();
    expect(ls).toHaveLength(4);
    let max = 0;
    for (const a of ls) max = Math.max(max, ls.filter((b) => b.started < a.ended && a.started < b.ended).length);
    expect(max).toBe(2);
  });

  it('a waiter that is aborted leaves the queue without running', async () => {
    const limiter = new RunLimiter(1);
    const release = await limiter.acquire();
    const ac = new AbortController();
    const waiting = provider('claude_cli', {}, { limiter }).complete({ ...ask('x'), signal: ac.signal });
    await new Promise((r) => setTimeout(r, 50));
    expect(limiter.waiting).toBe(1);
    ac.abort();
    expect((await failure(waiting)).status).toBe(499);
    expect(limiter.waiting).toBe(0);
    release();
    expect(limiter.running).toBe(0);
    expect(logs()).toHaveLength(0);
  });
});

describe('version detection', () => {
  it('finds an installed tool and its version, and a missing one', async () => {
    expect(await detectCli(FAKE)).toEqual({ installed: true, version: 'fake-cli 1.2.3 (test double)' });
    expect(await detectCli(join(dir, 'missing'))).toEqual({ installed: false, version: null });
    expect(cleanVersion('\u001b[1m2.1.0\u001b[0m (Claude Code) at /usr/local/lib/x\n')).toBe('2.1.0 (Claude Code) at …');
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
