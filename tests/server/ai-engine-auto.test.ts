// With no AI set up on the server, the owner's signed-in command-line tool answers on its own:
// Claude Code first, then Codex, then Grok. Never for a member, never over a choice the owner
// made, never with an own key saved, and never while sign-in is set to "never".
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { startTestServer, type TestClient, type TestServer } from '../helpers/server';
import { CLI_ADAPTER_IDS, binEnvName } from '../../server/ai/provider/cli';
import {
  AI_ENGINE_KEY, applyAutoPick, autoPickWanted, chooseAutoEngine, getAiEngine,
} from '../../server/settings/aiEngine';
import { autoPickEngine } from '../../server/settings/aiEngineAuto';
import { readPrefsRaw, writePrefsRaw } from '../../server/settings/prefs';
import { deleteInstanceSetting, setInstanceSetting } from '../../server/settings/instance';
import { SIGN_IN_MODE_KEY } from '../../server/auth/autoSignIn';
import { AI_ENGINE_ROUTES, type AiEngineState, type CliEngine } from '../../shared/aiEngine';
import { ROUTES } from '../../shared/api';
import type { AiStatus } from '../../shared/types';

const FAKE = resolve(__dirname, '../harness/fake-cli.mjs');
const missing = Object.fromEntries(
  CLI_ADAPTER_IDS.filter((id) => id !== 'acp').map((id) => [binEnvName(id), `/nonexistent/${id}-not-here`]),
);

describe('chooseAutoEngine', () => {
  const e = (id: CliEngine, installed: boolean, signedIn: boolean | null) => ({ id, installed, signedIn });
  it('prefers Claude Code, then Codex, then Grok, then the rest in order', () => {
    expect(chooseAutoEngine([e('cli:opencode', true, true), e('cli:grok', true, true), e('cli:codex', true, true)])).toBe('cli:codex');
    expect(chooseAutoEngine([e('cli:codex', true, true), e('cli:claude', true, true)])).toBe('cli:claude');
    expect(chooseAutoEngine([e('cli:opencode', true, true), e('cli:gemini', true, true)])).toBe('cli:opencode');
  });
  it('skips a tool that is missing, signed out or does not say', () => {
    expect(chooseAutoEngine([e('cli:claude', true, false), e('cli:codex', false, null), e('cli:grok', true, null)])).toBeNull();
    expect(chooseAutoEngine([e('cli:claude', true, false), e('cli:grok', true, true)])).toBe('cli:grok');
  });
});

describe('with no AI on the server', () => {
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;

  beforeAll(async () => {
    t = await startTestServer({ ...missing, AI_PROVIDER: 'none', CLAUDE_BIN: FAKE, CODEX_BIN: FAKE });
    owner = await t.login('owner-auto@example.com', 'Owner');
    member = await t.login('member-auto@example.com', 'Member');
  });
  afterAll(async () => { await t.close(); });
  afterEach(() => {
    delete process.env.FAKE_CLI_SIGNED_IN;
    deleteInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY);
    // Back to "never chosen" for the next test.
    const raw = readPrefsRaw(t.ctx, owner.userId);
    delete raw[AI_ENGINE_KEY];
    writePrefsRaw(t.ctx, owner.userId, raw);
    t.ctx.db.prepare('UPDATE users SET openai_key = NULL WHERE id = ?').run(owner.userId);
  });

  it("the owner's status picks the signed-in Claude Code and the AI is on", async () => {
    const r = await owner.get<AiStatus>(ROUTES.aiStatus);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, provider: 'cli:claude' });
    expect(getAiEngine(t.ctx, owner.userId).engine).toBe('cli:claude');
  });

  it('Settings › AI shows the picked tool as chosen', async () => {
    const r = await owner.get<AiEngineState>(AI_ENGINE_ROUTES.engine);
    expect(r.body.engine).toBe('cli:claude');
  });

  it('a member gets no pick and still sees the AI as off', async () => {
    const r = await member.get<AiStatus>(ROUTES.aiStatus);
    expect(r.body.enabled).toBe(false);
    expect(r.body.message).toContain('Claude Code, Codex or Grok');
    expect(autoPickWanted(t.ctx, member.userId)).toBe(false);
  });

  it('a tool that is not signed in is not picked', async () => {
    process.env.FAKE_CLI_SIGNED_IN = '0';
    expect(await autoPickEngine(t.ctx, owner.userId, Date.now() + 10 * 60_000)).toBeNull();
    expect(getAiEngine(t.ctx, owner.userId).engine).toBeUndefined();
  });

  it("never replaces the owner's own choice, not even 'server'", async () => {
    await owner.patch(AI_ENGINE_ROUTES.engine, { engine: 'server' });
    expect(autoPickWanted(t.ctx, owner.userId)).toBe(false);
    expect(applyAutoPick(t.ctx, owner.userId, [{ id: 'cli:claude', installed: true, signedIn: true }])).toBeNull();
    expect((await owner.get<AiStatus>(ROUTES.aiStatus)).body.enabled).toBe(false);
  });

  it('leaves an owner with their own key alone', () => {
    t.ctx.db.prepare("UPDATE users SET openai_key = 'x' WHERE id = ?").run(owner.userId);
    expect(autoPickWanted(t.ctx, owner.userId)).toBe(false);
  });

  it('does nothing while sign-in is set to never', () => {
    setInstanceSetting(t.ctx.db, SIGN_IN_MODE_KEY, "never", Date.now());
    expect(autoPickWanted(t.ctx, owner.userId)).toBe(false);
  });
});

it('does nothing when the server has an AI of its own', async () => {
  const t = await startTestServer({ ...missing, CLAUDE_BIN: FAKE });
  try {
    const owner = await t.login('owner-mock@example.com', 'Owner');
    expect(autoPickWanted(t.ctx, owner.userId)).toBe(false);
    expect((await owner.get<AiStatus>(ROUTES.aiStatus)).body.provider).toBe('mock');
  } finally {
    await t.close();
  }
});
