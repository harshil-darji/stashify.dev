// The owner's AI engine choice: owner-only routes, which provider getProvider returns for whom,
// the kill switch, and a read-along note produced through a (fake) command-line tool.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startTestServer, insertNoteRow, type TestClient, type TestServer } from '../helpers/server';
import { getProvider, unavailableReason } from '../../server/ai/provider/index';
import { CliProvider, CLI_ADAPTER_IDS, binEnvName } from '../../server/ai/provider/cli';
import { MockProvider } from '../../server/ai/provider/mock';
import { cliEngineFor, updateAiEngine, AI_ENGINE_KEY } from '../../server/settings/aiEngine';
import { readPrefsRaw } from '../../server/settings/prefs';
import { deleteInstanceSetting, setInstanceSetting } from '../../server/settings/instance';
import { SIGN_IN_MODE_KEY } from '../../server/auth/autoSignIn';
import { AI_ENGINE_ROUTES, type AiEngineState, type AiEngineTestResponse } from '../../shared/aiEngine';
import { ROUTES } from '../../shared/api';
import type { AiStatus } from '../../shared/types';

const FAKE = resolve(__dirname, '../harness/fake-cli.mjs');
/** Claude Code and Codex are the fake CLI; every other tool is missing, whatever this machine has. */
const BINS: Record<string, string> = {
  ...Object.fromEntries(CLI_ADAPTER_IDS.filter((id) => id !== 'acp').map((id) => [binEnvName(id), `/nonexistent/${id}-not-here`])),
  CLAUDE_BIN: FAKE,
  CODEX_BIN: FAKE,
};

let t: TestServer;
let owner: TestClient;
let member: TestClient;
let dir: string;
let logFile: string;

const logs = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { tool: string; argv: string[]; prompt: string }) : []);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ai-engine-'));
  logFile = join(dir, 'log.jsonl');
  process.env.FAKE_CLI_LOG = logFile;
  t = await startTestServer(BINS);
  owner = await t.login('owner-engine@example.com', 'Owner');
  member = await t.login('member-engine@example.com', 'Member');
});
afterAll(async () => {
  await t.close();
  delete process.env.FAKE_CLI_LOG;
  delete process.env.FAKE_CLI_REPLY;
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  rmSync(logFile, { force: true });
  delete process.env.FAKE_CLI_BEHAVIOR;
  delete process.env.FAKE_CLI_REPLY;
  await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'server', models: { 'cli:claude': null, 'cli:codex': null, 'cli:grok': null } });
});

describe('owner-only routes', () => {
  it('members get 403 on every route and nothing runs', async () => {
    expect((await member.get(AI_ENGINE_ROUTES.engine)).status).toBe(403);
    expect((await member.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:claude' })).status).toBe(403);
    expect((await member.post(AI_ENGINE_ROUTES.test, { engine: 'cli:claude' })).status).toBe(403);
    expect((await t.anon.get(AI_ENGINE_ROUTES.engine)).status).toBe(401);
    expect(logs()).toHaveLength(0);
  });

  it('GET lists each CLI with installed/version and the sign-in step', async () => {
    const r = await owner.get<AiEngineState>(AI_ENGINE_ROUTES.engine);
    expect(r.status).toBe(200);
    expect(r.body.engine).toBe('server');
    const byId = Object.fromEntries(r.body.engines.map((e) => [e.id, e]));
    expect(byId['cli:claude']).toMatchObject({ label: 'Claude Code', installed: true, version: '1.0.0', signedIn: true, command: 'fake-cli.mjs' });
    expect(byId['cli:claude'].models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(byId['cli:codex']).toMatchObject({ label: 'Codex', installed: true });
    expect(byId['cli:grok']).toMatchObject({ label: 'Grok', installed: false, version: null, command: 'grok-not-here' });
    expect(byId['cli:gemini']).toMatchObject({ label: 'Gemini CLI', installed: false });
    expect(byId['cli:claude'].signIn).toMatch(/claude.*\/login/);
    expect(byId['cli:codex'].signIn).toMatch(/codex login/);
    expect(byId['cli:grok'].signIn).toMatch(/grok login/);
    // Installed tools first.
    expect(r.body.engines.slice(0, 2).map((e) => e.id).sort()).toEqual(['cli:claude', 'cli:codex']);
    expect(r.body.engines.map((e) => e.id).sort()).toEqual(CLI_ADAPTER_IDS.map((id) => `cli:${id}`).sort());
    // Only the tools' own status checks ran: no prompt.
    expect(logs()).toHaveLength(0);
  });

  it('PATCH saves the engine and a model; bad values are refused', async () => {
    const r = await owner.patch<AiEngineState>(AI_ENGINE_ROUTES.engine, { engine: 'cli:codex', models: { 'cli:codex': 'gpt-5.1-codex' } });
    expect(r.status).toBe(200);
    expect(r.body.engine).toBe('cli:codex');
    expect(r.body.engines.find((e) => e.id === 'cli:codex')!.model).toBe('gpt-5.1-codex');
    expect(readPrefsRaw(t.ctx, owner.userId)[AI_ENGINE_KEY]).toEqual({ engine: 'cli:codex', models: { 'cli:codex': 'gpt-5.1-codex' } });
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:gemini' })).status).toBe(200);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:nope' })).status).toBe(400);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'gemini_cli' })).status).toBe(400);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { models: { 'cli:claude': 'x; rm -rf /' } })).status).toBe(400);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { models: { other: 'm' } })).status).toBe(400);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { extra: 1 })).status).toBe(400);
    expect((await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'own_key' })).status).toBe(400); // no own key yet
  });

  it('POST test runs "Reply with OK" and reports OK', async () => {
    process.env.FAKE_CLI_REPLY = 'not this';
    const r = await owner.post<AiEngineTestResponse>(AI_ENGINE_ROUTES.test, { engine: 'cli:claude', model: 'sonnet' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, reply: 'OK', message: null });
    const [l] = logs();
    expect(l.tool).toBe('claude');
    expect(l.prompt).toBe('Reply with OK');
    expect(l.argv[l.argv.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('POST test reports a sanitized sign-in error, and a missing tool', async () => {
    process.env.FAKE_CLI_BEHAVIOR = 'auth';
    const r = await owner.post<AiEngineTestResponse>(AI_ENGINE_ROUTES.test, { engine: 'cli:codex' });
    expect(r.body).toMatchObject({ ok: false, reply: null, message: 'Sign in to Codex in a terminal on the server first.' });
    const g = await owner.post<AiEngineTestResponse>(AI_ENGINE_ROUTES.test, { engine: 'cli:grok' });
    expect(g.body).toMatchObject({ ok: false, message: 'Grok is not installed on this server, or not on its PATH.' });
    expect((await owner.post(AI_ENGINE_ROUTES.test, { engine: 'cli:nope' })).status).toBe(400);
    expect((await owner.post(AI_ENGINE_ROUTES.test, { engine: 'server' })).status).toBe(400);
  });
});

describe('getProvider', () => {
  it('returns the CLI provider for the owner who picked one, with the saved model', async () => {
    await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:claude', models: { 'cli:claude': 'opus' } });
    const p = getProvider(t.ctx, owner.userId);
    expect(p).toBeInstanceOf(CliProvider);
    expect(p!.name).toBe('cli:claude');
    expect(p!.model).toBe('opus');
    const status = await owner.get<AiStatus>(ROUTES.aiStatus);
    expect(status.body).toMatchObject({ enabled: true, provider: 'cli:claude', model: 'opus', vision: false, tts: false });
  });

  it('a choice saved under the old ids still works, and is shown under the new ones', async () => {
    const raw = readPrefsRaw(t.ctx, owner.userId);
    t.ctx.db.prepare('UPDATE users SET prefs_json = ? WHERE id = ?').run(JSON.stringify({ ...raw, [AI_ENGINE_KEY]: { engine: 'codex_cli', models: { codex_cli: 'gpt-5', claude_cli: 'opus' } } }), owner.userId);
    expect(cliEngineFor(t.ctx, owner.userId)).toEqual({ engine: 'cli:codex', model: 'gpt-5' });
    expect(getProvider(t.ctx, owner.userId)!.name).toBe('cli:codex');
    const r = await owner.get<AiEngineState>(AI_ENGINE_ROUTES.engine);
    expect(r.body.engine).toBe('cli:codex');
    expect(r.body.engines.find((e) => e.id === 'cli:claude')!.model).toBe('opus');
    // The old ids are still accepted by the routes.
    expect((await owner.patch<AiEngineState>(AI_ENGINE_ROUTES.engine, { engine: 'grok_cli', models: { grok_cli: 'grok-4' } })).body.engine).toBe('cli:grok');
    expect(readPrefsRaw(t.ctx, owner.userId)[AI_ENGINE_KEY]).toEqual({ engine: 'cli:grok', models: { 'cli:codex': 'gpt-5', 'cli:claude': 'opus', 'cli:grok': 'grok-4' } });
    process.env.FAKE_CLI_REPLY = 'not this';
    const ok = await owner.post<AiEngineTestResponse>(AI_ENGINE_ROUTES.test, { engine: 'claude_cli' });
    expect(ok.body).toMatchObject({ ok: true, reply: 'OK' });
  });

  it('members never get a CLI provider, even with a stored choice', async () => {
    // Forge a stored choice for the member directly in the database.
    t.ctx.db.prepare('UPDATE users SET prefs_json = ? WHERE id = ?').run(JSON.stringify({ [AI_ENGINE_KEY]: { engine: 'cli:claude' } }), member.userId);
    expect(cliEngineFor(t.ctx, member.userId)).toBeNull();
    expect(getProvider(t.ctx, member.userId)).toBeInstanceOf(MockProvider);
    expect(() => updateAiEngine(t.ctx, member.userId, { engine: 'cli:claude' })).toThrow(/Only the owner/);
    const status = await member.get<AiStatus>(ROUTES.aiStatus);
    expect(status.body.provider).toBe('mock');
  });

  it('stays off while sign-in is set to never, since anyone with the address acts as the owner', async () => {
    await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:claude' });
    expect(getProvider(t.ctx, owner.userId)).toBeInstanceOf(CliProvider);
    setInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY, 'never', Date.now());
    try {
      expect(cliEngineFor(t.ctx, owner.userId)).toBeNull();
      expect(getProvider(t.ctx, owner.userId)).toBeInstanceOf(MockProvider);
      expect((await owner.get<AiEngineState>(AI_ENGINE_ROUTES.engine)).body.cliPaused).toBe(true);
    } finally {
      deleteInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY);
    }
    expect((await owner.get<AiEngineState>(AI_ENGINE_ROUTES.engine)).body.cliPaused).toBe(false);
  });

  it("'server' is today's behaviour", async () => {
    expect(getProvider(t.ctx, owner.userId)).toBeInstanceOf(MockProvider);
  });

  it('read-along runs through the chosen CLI and makes a margin note', async () => {
    await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:claude' });
    const sentence = 'The river freezes every July in this town.';
    process.env.FAKE_CLI_REPLY = JSON.stringify({ say: true, notes: [{ quote: sentence, kind: 'question', text: 'Is July winter there?' }] });
    const id = insertNoteRow(t.ctx, owner.userId, { text: sentence });
    const res = await owner.post('/api/ai', {
      task: 'read', requestId: 'req-cli-1', noteId: id, title: 'T', noteText: sentence, targets: [{ blockId: 'b1', text: sentence }],
    });
    expect(res.status).toBe(200);
    expect(res.body.said).toBe(true);
    expect(res.body.thoughts[0]).toMatchObject({ quote: sentence, kind: 'question' });
    expect(res.body.thoughts[0].messages[0].text).toBe('Is July winter there?');
    const [l] = logs();
    expect(l.tool).toBe('claude');
    expect(l.prompt).toContain('Reply with only one JSON object');
  });
});

describe('kill switch', () => {
  it('AI_DISABLED stops everything, the CLI engine and its test included', async () => {
    const off = await startTestServer({ ...BINS, AI_DISABLED: '1' });
    try {
      const o = await off.login('owner-off@example.com');
      expect((await o.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:claude' })).status).toBe(200);
      expect(getProvider(off.ctx, o.userId)).toBeNull();
      expect(unavailableReason(off.ctx, o.userId)).toBe('disabled');
      const r = await o.post(AI_ENGINE_ROUTES.test, { engine: 'cli:claude' });
      expect(r.status).toBe(409);
      expect(logs()).toHaveLength(0);
    } finally {
      await off.close();
    }
  });

  it("'server' ignores the owner's own key; 'own_key' and no choice use it", async () => {
    const srv = await startTestServer({ ...BINS, AI_PROVIDER: 'openai', OPENAI_API_KEY: '' });
    try {
      const o = await srv.login('owner-key@example.com');
      expect(unavailableReason(srv.ctx, o.userId)).toBe('no_key');
      expect((await o.patch(ROUTES.settings, { openaiKey: 'sk-test-ABCDEFGHIJKLMNOPQRSTUV-wxyz' })).status).toBe(200);
      expect(unavailableReason(srv.ctx, o.userId)).toBeNull();
      expect((await o.get<AiEngineState>(AI_ENGINE_ROUTES.engine)).body).toMatchObject({ engine: 'own_key', hasOwnKey: true });
      await o.patch(AI_ENGINE_ROUTES.engine, { engine: 'server' });
      expect(unavailableReason(srv.ctx, o.userId)).toBe('no_key');
      await o.patch(AI_ENGINE_ROUTES.engine, { engine: 'own_key' });
      expect(unavailableReason(srv.ctx, o.userId)).toBeNull();
      expect(getProvider(srv.ctx, o.userId)!.name).toBe('openai');
    } finally {
      await srv.close();
    }
  });

  it('a CLI engine works even when the server has no provider of its own', async () => {
    const none = await startTestServer({ ...BINS, AI_PROVIDER: 'none' });
    try {
      const o = await none.login('owner-none@example.com');
      expect(getProvider(none.ctx, o.userId)).toBeNull();
      await o.patch(AI_ENGINE_ROUTES.engine, { engine: 'cli:codex' });
      expect(getProvider(none.ctx, o.userId)).toBeInstanceOf(CliProvider);
    } finally {
      await none.close();
    }
  });
});
