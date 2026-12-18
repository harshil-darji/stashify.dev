// The command-line AI provider, run through the harness adapters against Plush's fake CLI
// (tests/harness/fake-cli.mjs): one text-only turn per call with tools and MCP off, the prompt
// and JSON line, streaming, a fresh empty working directory, environment scrubbing, sign-in and
// other errors, a missing tool, a tool attempt, timeout and abort (the whole process group),
// the output cap, the concurrency limit and detection.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CLI_ADAPTER_IDS, CLI_IMAGE_PLACEHOLDER, CLI_JSON_LINE, CliProvider, RunLimiter, binEnvName, binsFromEnv, acpEnvFrom,
  cliEngineIds, createCliProvider, detectEngines, flattenMessages, isStashifySecret, knownCliEngine, looksLikeAuthError,
  sanitizeDetail, scrubEnv, type CliProviderSetup,
} from '../../server/ai/provider/cli';
import { ProviderError, type CompletionRequest } from '../../server/ai/provider/types';
import { parseModelJson } from '../../server/ai/provider/json';
import { normalizeEngine, type CliEngine } from '../../shared/aiEngine';

const FAKE = resolve(__dirname, '../harness/fake-cli.mjs');
const FIXTURES = resolve(__dirname, '../harness/fixtures');

/** Every tool points at a path that doesn't exist, unless a test says otherwise. */
function missingBins(dir: string): Record<string, string> {
  return Object.fromEntries(CLI_ADAPTER_IDS.filter((id) => id !== 'acp').map((id) => [id, join(dir, `no-such-${id}`)]));
}

let dir: string;
let logFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-test-'));
  logFile = join(dir, 'log.jsonl');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

interface LogLine { tool: string; argv: string[]; cwd: string; cwdEntries: string[]; prompt: string; secrets: string[]; pid: number; started: number; ended: number; childPid?: number }
const logs = (): LogLine[] => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine) : []);

function provider(engine: CliEngine, env: Record<string, string> = {}, extra: CliProviderSetup = {}): CliProvider {
  const p = createCliProvider(engine, {
    bins: { ...missingBins(dir), claude: FAKE, codex: FAKE, grok: FAKE, gemini: FAKE, pi: FAKE },
    limiter: new RunLimiter(2),
    env: { ...process.env, FAKE_CLI_LOG: logFile, FAKE_CLI_REPLY: 'fine', ...env },
    ...extra,
  });
  if (!p) throw new Error(`no provider for ${engine}`);
  return p;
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

describe('engines', () => {
  it('lists every harness adapter under a cli: id, and maps the ids saved before', () => {
    expect(cliEngineIds()).toEqual(CLI_ADAPTER_IDS.map((id) => `cli:${id}`));
    expect(cliEngineIds().slice(0, 3)).toEqual(['cli:claude', 'cli:codex', 'cli:grok']);
    expect(knownCliEngine('cli:gemini')).toBe(true);
    expect(knownCliEngine('cli:nope')).toBe(false);
    expect(knownCliEngine('claude_cli')).toBe(false);
    expect(normalizeEngine('claude_cli')).toBe('cli:claude');
    expect(normalizeEngine('codex_cli')).toBe('cli:codex');
    expect(normalizeEngine('grok_cli')).toBe('cli:grok');
    expect(normalizeEngine('server')).toBe('server');
    expect(normalizeEngine('cli:Bad Id')).toBeNull();
    expect(createCliProvider('cli:nope')).toBeNull();
  });

  it('reads a command override per tool and the custom ACP agent from the environment', () => {
    expect(binEnvName('claude')).toBe('CLAUDE_BIN');
    expect(binEnvName('gemini')).toBe('GEMINI_BIN');
    expect(binsFromEnv({ CLAUDE_BIN: '/opt/claude', GEMINI_BIN: ' gem ', OTHER_BIN: 'x', ACP_BIN: 'y' })).toEqual({ claude: '/opt/claude', gemini: 'gem' });
    expect(acpEnvFrom({ ACP_COMMAND: 'agent', ACP_ARGS: '["acp"]', HOME: '/h' })).toEqual({ ACP_COMMAND: 'agent', ACP_ARGS: '["acp"]' });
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

describe('messages', () => {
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
    const out = scrubEnv({ HOME: '/h', PATH: '/bin', SEALING_KEY: 'k', SESSION_SECRET: 's', OWNER_SETUP_TOKEN: 't', OPENAI_API_KEY: 'o', OPENAI_BASE_URL: 'u', GOOGLE_CLIENT_SECRET: 'g', SMTP_PASS: 'p', BRAVE_API_KEY: 'b', XAI_API_KEY: 'x' });
    expect(out).toEqual({ HOME: '/h', PATH: '/bin', XAI_API_KEY: 'x' });
    expect(isStashifySecret('smtp_user')).toBe(true);
  });

  it('no tool ever sees them, whichever protocol it speaks', async () => {
    const secrets = { SEALING_KEY: 'k', SESSION_SECRET: 's', OWNER_SETUP_TOKEN: 't', OPENAI_API_KEY: 'o', OPENAI_BASE_URL: 'u', GOOGLE_CLIENT_SECRET: 'g', GOOGLE_CLIENT_ID: 'i', SMTP_PASS: 'p', SMTP_USER: 'u', BRAVE_API_KEY: 'b' };
    for (const engine of ['cli:claude', 'cli:codex', 'cli:grok', 'cli:gemini', 'cli:pi'] as const) {
      await provider(engine, secrets).complete(ask('hi'));
    }
    expect(logs().map((l) => l.tool)).toEqual(['claude', 'codex', 'grok', 'acp', 'pi']);
    for (const l of logs()) expect(l.secrets, l.tool).toEqual([]);
  });
});

describe('running each engine', () => {
  it('claude: one text-only turn, tools and MCP off, nothing saved, in a fresh empty cwd removed afterwards', async () => {
    const r = await provider('cli:claude').complete(ask('Reply with OK', true));
    expect(r.text).toBe('OK');
    expect(r.model).toBe('Claude Code');
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    const [l] = logs();
    expect(l.tool).toBe('claude');
    expect(l.prompt).toBe(`Reply with OK\n\n${CLI_JSON_LINE}`);
    const argv = l.argv.join(' ');
    expect(l.argv[l.argv.indexOf('--tools') + 1]).toBe('');
    expect(argv).toContain('--strict-mcp-config');
    expect(argv).toContain('--no-session-persistence');
    expect(argv).not.toContain('--append-system-prompt');
    expect(l.cwdEntries).toEqual([]);
    expect(l.cwd).toContain('stashify-cli-');
    expect(existsSync(l.cwd)).toBe(false);
  });

  it('passes the model', async () => {
    const p = provider('cli:claude', {}, { model: 'sonnet' });
    expect(p.model).toBe('sonnet');
    await p.complete(ask('hi'));
    const [l] = logs();
    expect(l.argv[l.argv.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('codex: app-server, shell tools off', async () => {
    const r = await provider('cli:codex', { FAKE_CLI_REPLY: 'from codex' }).complete(ask('hi'));
    expect(r.text).toBe('from codex');
    const [l] = logs();
    expect(l.tool).toBe('codex');
    expect(l.prompt).toBe('hi');
    expect(l.argv.join(' ')).toContain('features.shell_tool=false');
  });

  it('grok: ACP over stdin with tools off, so a long prompt is fine', async () => {
    const long = 'a'.repeat(200 * 1024);
    const r = await provider('cli:grok', { FAKE_CLI_REPLY: 'G' }).complete(ask(long));
    expect(r.text).toBe('G');
    const [l] = logs();
    expect(l.tool).toBe('grok');
    expect(l.prompt).toBe(long);
    expect(l.argv[l.argv.indexOf('--tools') + 1]).toBe('');
    expect(l.argv).not.toContain(long);
  });

  it('an ACP agent (Gemini CLI) and Pi answer the same way', async () => {
    expect((await provider('cli:gemini', { FAKE_CLI_REPLY: 'from gemini' }).complete(ask('hi'))).text).toBe('from gemini');
    expect((await provider('cli:pi', { FAKE_CLI_REPLY: 'from pi' }).complete(ask('hi'))).text).toBe('from pi');
    const [gemini, pi] = logs();
    expect(gemini.argv).toEqual(['--acp']);
    expect(pi.argv).toEqual(expect.arrayContaining(['--no-tools', '--no-mcp', '--no-session']));
  });

  it('JSON mode replies parse with the defensive parser', async () => {
    const r = await provider('cli:claude', { FAKE_CLI_REPLY: 'Sure! ```json\n{"say": false,}\n```' }).complete(ask('x', true));
    expect(parseModelJson(r.text)).toEqual({ say: false });
  });

  it('stream() yields the text as the tool writes it, then done', async () => {
    const chunks = [];
    for await (const c of provider('cli:claude', { FAKE_CLI_REPLY: 'streamed' }).stream(ask('x'))) chunks.push(c);
    expect(chunks.map((c) => c.type)).toEqual(['delta', 'done']);
    expect(chunks[0]).toEqual({ type: 'delta', text: 'streamed' });
  });

  it('holds back text an ACP agent may still replace, and sends the final text once', async () => {
    const chunks = [];
    for await (const c of provider('cli:grok', { FAKE_CLI_REPLY: 'whole' }).stream(ask('x'))) chunks.push(c);
    expect(chunks).toEqual([
      { type: 'delta', text: 'whole' },
      { type: 'done', result: expect.objectContaining({ text: 'whole' }) },
    ]);
  });

  it('offers no tools and no vision', () => {
    const p = provider('cli:claude');
    expect(p.tools).toBe(false);
    expect(p.vision).toBe(false);
    expect(p.name).toBe('cli:claude');
  });
});

describe('failures', () => {
  it('sign-in errors ask the owner to sign in in a terminal', async () => {
    for (const [engine, label] of [['cli:claude', 'Claude Code'], ['cli:codex', 'Codex'], ['cli:grok', 'Grok'], ['cli:pi', 'Pi']] as const) {
      const e = await failure(provider(engine, { FAKE_CLI_BEHAVIOR: 'auth' }).complete(ask('x')));
      expect(e.message, engine).toBe(`Sign in to ${label} in a terminal on the server first.`);
      expect(e.status).toBe(401);
      expect(e.info?.code, engine).toBe('cli_signed_out');
    }
  });

  it('other errors are short and never show home paths', async () => {
    const e = await failure(provider('cli:claude', {
      FAKE_CLI_REPLY: '',
      FAKE_CLI_FIXTURE: join(FIXTURES, 'codex-crash.jsonl'),
      FAKE_CLI_EXIT: '3',
      FAKE_CLI_STDERR: `noise\nerror: model "nope" not found in ${process.env.HOME ?? '/home/x'}/.claude/settings.json`,
    }).complete(ask('x')));
    expect(e.message).toMatch(/^Claude Code stopped with an error\. It said: error: model "nope" not found/);
    expect(e.message).not.toContain(process.env.HOME ?? '/nonexistent');
    expect(e.message).not.toContain('settings.json');
    // The tool's own words are kept for the owner's error details (redacted there, not here).
    expect(e.info?.code).toBeUndefined();
    expect(e.info?.raw).toContain('model "nope" not found');
  });

  it('a missing binary says so', async () => {
    const e = await failure(createCliProvider('cli:codex', { bins: { codex: join(dir, 'no-such-codex') } })!.complete(ask('x')));
    expect(e.message).toBe('Codex is not installed on this server, or not on its PATH.');
    expect(e.status).toBe(503);
    expect(e.info?.code).toBe('cli_missing');
    const g = await failure(createCliProvider('cli:gemini', { bins: { gemini: join(dir, 'no-such-gemini') } })!.complete(ask('x')));
    expect(g.message).toBe('Gemini CLI is not installed on this server, or not on its PATH.');
  });

  it('a tool attempt stops the answer', async () => {
    const e = await failure(provider('cli:codex', { FAKE_CLI_REPLY: '', FAKE_CLI_FIXTURE: join(FIXTURES, 'codex-denied.jsonl') }).complete(ask('x')));
    expect(e.message).toMatch(/^Codex tried to use a tool\./);
    expect(e.info?.code).toBe('tool_use');
    const g = await failure(provider('cli:grok', { FAKE_CLI_REPLY: '', FAKE_CLI_FIXTURE: join(FIXTURES, 'grok-permission.jsonl') }).complete(ask('x')));
    expect(g.message).toMatch(/^Grok tried to use a tool\./);
  });

  it('a timeout kills the tool and everything it started', async () => {
    const t0 = Date.now();
    const e = await failure(provider('cli:claude', { FAKE_CLI_BEHAVIOR: 'hang', FAKE_CLI_SLEEP_MS: '20000' }, { timeoutMs: 400 }).complete(ask('x')));
    expect(e.message).toBe('Claude Code took too long to answer.');
    expect(e.status).toBe(504);
    expect(e.info?.code).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(5000);
    const [l] = logs();
    await expect.poll(() => alive(l.pid), { timeout: 3000 }).toBe(false);
    await expect.poll(() => alive(l.childPid!), { timeout: 3000 }).toBe(false);
    expect(existsSync(l.cwd)).toBe(false);
  });

  it('an abort kills the tool', async () => {
    const ac = new AbortController();
    const run = provider('cli:codex', { FAKE_CLI_BEHAVIOR: 'hang', FAKE_CLI_SLEEP_MS: '20000' }).complete({ ...ask('x'), signal: ac.signal });
    await expect.poll(() => logs().length, { timeout: 5000 }).toBe(1);
    ac.abort();
    const e = await failure(run);
    expect(e.status).toBe(499);
    expect(e.info?.code).toBe('aborted');
    const [l] = logs();
    await expect.poll(() => alive(l.pid), { timeout: 3000 }).toBe(false);
    await expect.poll(() => alive(l.childPid!), { timeout: 3000 }).toBe(false);
  });

  it('caps the answer', async () => {
    const e = await failure(provider('cli:claude', { FAKE_CLI_REPLY: 'x'.repeat(1024), FAKE_CLI_REPLY_REPEAT: '400' }, { maxOutputBytes: 256 * 1024 }).complete(ask('x')));
    expect(e.message).toBe('Claude Code wrote more output than this server accepts.');
    expect(e.info?.code).toBe('too_large');
  });
});

describe('concurrency', () => {
  it('runs at most two at a time; the rest wait', async () => {
    const limiter = new RunLimiter(2);
    const env = { FAKE_CLI_DELAY_MS: '400' };
    const ps = [1, 2, 3, 4].map(() => provider('cli:claude', env, { limiter }).complete(ask('x')));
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
    const waiting = provider('cli:claude', {}, { limiter }).complete({ ...ask('x'), signal: ac.signal });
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

describe('detection', () => {
  it('finds installed tools, their versions, sign-in and models, and missing ones', async () => {
    const found = await detectEngines({
      bins: { ...missingBins(dir), claude: FAKE, codex: FAKE },
      env: { ...process.env, FAKE_CLI_VERSION: '2.1.328 (Claude Code)', SESSION_SECRET: 'hidden', FAKE_CLI_ENV_FILE: join(dir, 'env.json') },
    });
    const byId = Object.fromEntries(found.map((e) => [e.id, e]));
    expect(found.map((e) => e.id)).toEqual(cliEngineIds());
    expect(byId['cli:claude']).toMatchObject({ label: 'Claude Code', command: 'fake-cli.mjs', installed: true, version: '2.1.328', signedIn: true, problem: null });
    expect(byId['cli:claude'].models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(byId['cli:codex']).toMatchObject({ installed: true, signedIn: true });
    expect(byId['cli:grok']).toMatchObject({ label: 'Grok', command: 'no-such-grok', installed: false, version: null, signedIn: null, models: [] });
    expect(byId['cli:grok'].signIn).toMatch(/grok login/);
    expect(byId['cli:acp']).toMatchObject({ installed: false, command: '', problem: 'Set ACP_COMMAND and ACP_ARGS to configure a custom ACP agent.' });
    expect(byId['cli:gemini'].problem).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')).secrets).toEqual([]);
  });

  it('reports a signed-out tool with a short problem', async () => {
    const [claude] = await detectEngines({ bins: { ...missingBins(dir), claude: FAKE }, env: { ...process.env, FAKE_CLI_AUTH_TEXT: 'Not logged in' } });
    expect(claude).toMatchObject({ installed: true, signedIn: false, problem: 'Claude Code is not signed in.' });
  });

  it('runs the custom ACP agent from ACP_COMMAND', async () => {
    const found = await detectEngines({ bins: missingBins(dir), extraEnv: { ACP_COMMAND: FAKE, ACP_ARGS: '["acp"]', ACP_NAME: 'House agent' } });
    expect(found.find((e) => e.id === 'cli:acp')).toMatchObject({ label: 'House agent', installed: true });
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
