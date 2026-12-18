// @vitest-environment jsdom
// Settings › Profile › AI engine against a mocked fetch (run: npx vitest run web/src/settings).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AiEngineRow } from '../sections/AiEngineRow';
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
      { id: 'claude_cli', label: 'Claude Code', command: 'claude', installed: true, version: '2.1.0 (Claude Code)', signIn: 'Run claude in a terminal on the server, then type /login.', model: null },
      { id: 'codex_cli', label: 'Codex', command: 'codex', installed: true, version: 'codex-cli 0.80.0', signIn: 'Run codex login in a terminal on the server.', model: 'gpt-5' },
      { id: 'grok_cli', label: 'Grok CLI', command: 'grok', installed: false, version: null, signIn: 'Run grok login in a terminal on the server.', model: null },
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
      return c.body.engine === 'claude_cli'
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
    expect(screen.getByTestId('ai-engine-found-claude_cli').textContent).toBe('Installed · 2.1.0 (Claude Code)');
    expect(screen.getByTestId('ai-engine-found-grok_cli').textContent).toBe('Not found on this server');
    expect(screen.getByText(/Run codex login in a terminal on the server/)).toBeTruthy();
    expect((screen.getByTestId('ai-engine-grok_cli') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('ai-engine-own_key') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('ai-engine-model-codex_cli') as HTMLInputElement).value).toBe('gpt-5');
    expect((screen.getByTestId('ai-engine-server') as HTMLInputElement).checked).toBe(true);
  });

  it('picking a tool saves it and refreshes the AI status', async () => {
    const user = userEvent.setup();
    render(<AiEngineRow />);
    await user.click(await screen.findByTestId('ai-engine-claude_cli'));
    await waitFor(() => expect((screen.getByTestId('ai-engine-claude_cli') as HTMLInputElement).checked).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ engine: 'claude_cli' });
    expect(screen.getByTestId('ai-engine-msg').textContent).toBe('Saved. Your AI now runs on Claude Code.');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/status')).toBe(true));
  });

  it('Test shows OK or the reason, and saves a changed model first', async () => {
    const user = userEvent.setup();
    render(<AiEngineRow />);
    await user.type(await screen.findByTestId('ai-engine-model-claude_cli'), 'sonnet');
    await user.click(screen.getByTestId('ai-engine-test-claude_cli'));
    expect((await screen.findByTestId('ai-engine-result-claude_cli')).textContent).toBe('OK. It answered “OK” in 1.2 s.');
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ models: { claude_cli: 'sonnet' } });
    expect(calls.find((c) => c.url.endsWith('/test'))!.body).toEqual({ engine: 'claude_cli', model: 'sonnet' });
    await user.click(screen.getByTestId('ai-engine-test-codex_cli'));
    expect((await screen.findByTestId('ai-engine-result-codex_cli')).textContent).toBe('Sign in to Codex in a terminal on the server first.');
    expect((screen.getByTestId('ai-engine-test-grok_cli') as HTMLButtonElement).disabled).toBe(true);
  });

  it('members see nothing and never ask', async () => {
    setRole('member');
    const { container } = render(<AiEngineRow />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
    expect(calls).toHaveLength(0);
  });

  it('a 403 (not the owner) shows nothing', async () => {
    sessionStore.patch({ auth: null });
    respond = () => ({ status: 403, body: { error: 'owner_only', message: 'Only the owner of this site can do that.' } });
    const { container } = render(<AiEngineRow />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
