// @vitest-environment jsdom
// Settings › AI › AI engine against a mocked fetch (run: npx vitest run web/src/settings).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AiEngineRow, AI_ENGINE_MEMBER_NOTE } from '../sections/AiEngineRow';
import { sessionStore } from '../../state/session';
import { AI_ENGINE_EXPLAINER, type AiEngineState } from '../../../../shared/aiEngine';
import type { AuthState } from '../../../../shared/auth';

vi.mock('../applyPrefs', () => ({ applyPrefs: vi.fn() }));

type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let state: AiEngineState;
let respond: (c: Call) => { status: number; body?: unknown };

function baseState(): AiEngineState {
  return {
    engine: 'server',
    hasOwnKey: false,
    cliPaused: false,
    engines: [
      { id: 'cli:claude', label: 'Claude Code', command: 'claude', installed: true, version: '2.1.0', signedIn: true, problem: null, signIn: 'Run claude in a terminal on the server, then type /login.', model: null, models: [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }] },
      { id: 'cli:codex', label: 'Codex', command: 'codex', installed: true, version: '0.80.0', signedIn: false, problem: 'Codex is not signed in.', signIn: 'Run codex login in a terminal on the server.', model: 'gpt-5', models: [] },
      { id: 'cli:grok', label: 'Grok', command: 'grok', installed: false, version: null, signedIn: null, problem: null, signIn: 'Run grok login in a terminal on the server.', model: null, models: [] },
      { id: 'cli:gemini', label: 'Gemini CLI', command: 'gemini', installed: false, version: null, signedIn: null, problem: null, signIn: 'Run gemini in a terminal on the server and sign in there.', model: null, models: [] },
    ],
  };
}

function setRole(role: AuthState['role']) {
  sessionStore.patch({ auth: { needsSetup: false, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role, hasPassword: true } });
}

beforeEach(() => {
  calls = [];
  state = baseState();
  respond = (c) => {
    if (c.url === '/api/admin/ai-engine' && c.method === 'GET') return { status: 200, body: state };
    if (c.url === '/api/admin/ai-engine' && c.method === 'PATCH') {
      if (c.body.engine) state = { ...state, engine: c.body.engine };
      if (c.body.models) state = { ...state, engines: state.engines.map((e) => (e.id in c.body.models ? { ...e, model: c.body.models[e.id] } : e)) };
      return { status: 200, body: state };
    }
    if (c.url === '/api/admin/ai-engine/test') {
      return c.body.engine === 'cli:claude'
        ? { status: 200, body: { ok: true, reply: 'OK', message: null, ms: 1200 } }
        : { status: 200, body: { ok: false, reply: null, message: 'Sign in to Codex in a terminal on the server first.', ms: 300 } };
    }
    if (c.url === '/api/ai/status') return { status: 200, body: { enabled: true, provider: state.engine, model: null, vision: false, webSearch: false, tts: false, message: null, usage: { used: 0, limit: null, remaining: null, periodStart: 0 } } };
    return { status: 404, body: { error: 'not_found', message: 'Not found' } };
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
  setRole('owner');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ auth: null });
});

describe('AiEngineRow', () => {
  it('shows each tool with its version or "Not found", the sign-in step and the explainer', async () => {
    render(<AiEngineRow />);
    expect(await screen.findByTestId('ai-engine')).toBeTruthy();
    expect(screen.getByText(AI_ENGINE_EXPLAINER)).toBeTruthy();
    expect(screen.getByTestId('ai-engine-found-cli:claude').textContent).toBe('Installed · 2.1.0 · Signed in');
    expect(screen.getByTestId('ai-engine-found-cli:codex').textContent).toBe('Installed · 0.80.0 · Not signed in');
    expect(screen.getByText(/Run codex login in a terminal on the server/)).toBeTruthy();
    // Tools the server didn't find are listed by name with their sign-in step, and can't be picked.
    expect(screen.getByTestId('ai-engine-missing').textContent).toContain('Not on this server (2)');
    expect(screen.getByTestId('ai-engine-found-cli:grok').textContent).toBe('Not found on this server (looked for grok)');
    expect(screen.getByTestId('ai-engine-card-cli:gemini').textContent).toContain('Gemini CLI');
    expect(screen.getByTestId('ai-engine-card-cli:gemini').textContent).toContain('Once installed: Run gemini in a terminal on the server and sign in there.');
    expect(screen.queryByTestId('ai-engine-cli:grok')).toBeNull();
    expect((screen.getByTestId('ai-engine-own_key') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('ai-engine-model-cli:codex') as HTMLInputElement).value).toBe('gpt-5');
    // The models a tool lists are offered as suggestions.
    const list = (screen.getByTestId('ai-engine-model-cli:claude') as HTMLInputElement).list;
    expect([...(list?.options ?? [])].map((o) => o.value)).toEqual(['opus', 'sonnet']);
    expect((screen.getByTestId('ai-engine-server') as HTMLInputElement).checked).toBe(true);
  });

  it('picking a tool saves it and refreshes the AI status', async () => {
    const user = userEvent.setup();
    render(<AiEngineRow />);
    await user.click(await screen.findByTestId('ai-engine-cli:claude'));
    await waitFor(() => expect((screen.getByTestId('ai-engine-cli:claude') as HTMLInputElement).checked).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ engine: 'cli:claude' });
    expect(screen.getByTestId('ai-engine-msg').textContent).toBe('Saved. Your AI now runs on Claude Code.');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/status')).toBe(true));
  });

  it('Test shows OK or the reason, and saves a changed model first', async () => {
    const user = userEvent.setup();
    render(<AiEngineRow />);
    await user.type(await screen.findByTestId('ai-engine-model-cli:claude'), 'sonnet');
    await user.click(screen.getByTestId('ai-engine-test-cli:claude'));
    expect((await screen.findByTestId('ai-engine-result-cli:claude')).textContent).toBe('OK. It answered “OK” in 1.2 s.');
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ models: { 'cli:claude': 'sonnet' } });
    expect(calls.find((c) => c.url.endsWith('/test'))!.body).toEqual({ engine: 'cli:claude', model: 'sonnet' });
    await user.click(screen.getByTestId('ai-engine-test-cli:codex'));
    expect((await screen.findByTestId('ai-engine-result-cli:codex')).textContent).toBe('Sign in to Codex in a terminal on the server first.');
  });

  it('a saved tool the server no longer finds keeps its card, so the choice can be seen and changed', async () => {
    state = { ...state, engine: 'cli:grok' };
    render(<AiEngineRow />);
    const radio = (await screen.findByTestId('ai-engine-cli:grok')) as HTMLInputElement;
    expect(radio.checked).toBe(true);
    expect(radio.disabled).toBe(true);
    expect(screen.getByTestId('ai-engine-missing').textContent).toContain('Not on this server (1)');
  });

  it('members see who picks the AI and never ask', async () => {
    setRole('member');
    render(<AiEngineRow />);
    expect((await screen.findByTestId('ai-engine-member')).textContent).toBe(AI_ENGINE_MEMBER_NOTE);
    expect(screen.queryByTestId('ai-engine')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('a 403 (not the owner) shows the same note and no choices', async () => {
    sessionStore.patch({ auth: null });
    respond = () => ({ status: 403, body: { error: 'owner_only', message: 'Only the owner of this site can do that.' } });
    render(<AiEngineRow />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(await screen.findByTestId('ai-engine-member')).toBeTruthy();
    expect(screen.queryByTestId('ai-engine')).toBeNull();
  });
});
