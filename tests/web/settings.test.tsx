// @vitest-environment jsdom
// OWNER: S14 settings-memory. Client: prefs apply live + persist, search filters settings,
// "About you" add/edit/delete/undo, the own key is never shown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_PREFS, type Memory, type Prefs } from '../../shared/types';
import type { SettingsResponseExt } from '../../server/settings/contract';
import { SettingsDialog } from '../../web/src/settings/SettingsDialog';
import { applyPrefs, applyCachedPrefs } from '../../web/src/settings/applyPrefs';
import { resetSettingsState, flushPrefs } from '../../web/src/settings/settingsStore';
import { sessionStore } from '../../web/src/state/session';
import { matchesQuery } from '../../web/src/settings/search';
import { navigate } from '../../web/src/lib/router';

// ---------- a tiny fake server ----------
interface Fake {
  settings: SettingsResponseExt;
  memories: Memory[];
  patches: unknown[];
  failPatch: boolean;
  calls: string[];
}
let fake: Fake;
let seq = 0;

function baseSettings(): SettingsResponseExt {
  return {
    profile: { displayName: 'Robin', email: 'robin@example.com', avatarUrl: null },
    prefs: { ...DEFAULT_PREFS },
    onboarded: true,
    hasOwnKey: false,
    ownAi: { hasKey: false, keyHint: null, baseUrl: null, model: null },
    usage: { used: 12, limit: 100, remaining: 88, periodStart: Date.UTC(2026, 11, 1) },
    serverAi: { provider: 'mock', model: 'test-model' },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function handle(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = typeof input === 'string' ? input : input.toString();
  const method = (init.method ?? 'GET').toUpperCase();
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  fake.calls.push(`${method} ${url}`);
  if (url === '/api/settings' && method === 'GET') return json(200, fake.settings);
  if (url === '/api/settings' && method === 'PATCH') {
    fake.patches.push(body);
    if (fake.failPatch) return json(500, { error: 'server_error', message: 'nope' });
    if (body.prefs) fake.settings.prefs = { ...fake.settings.prefs, ...body.prefs };
    if ('openaiKey' in body) {
      const k = body.openaiKey as string | null;
      fake.settings.hasOwnKey = Boolean(k);
      fake.settings.ownAi = k ? { hasKey: true, keyHint: `…${k.slice(-4)}`, baseUrl: body.openaiBaseUrl ?? null, model: body.openaiModel ?? null }
        : { hasKey: false, keyHint: null, baseUrl: null, model: null };
    }
    if ('displayName' in body) fake.settings.profile.displayName = body.displayName;
    return json(200, fake.settings);
  }
  if (url === '/api/memory' && method === 'GET') return json(200, { items: fake.memories });
  if (url === '/api/memory' && method === 'POST') {
    const item: Memory = { id: `m${++seq}`, text: String(body.text).trim(), source: 'user', createdAt: seq, updatedAt: seq };
    fake.memories.push(item);
    return json(201, { item });
  }
  const m = /^\/api\/memory\/(.+)$/.exec(url);
  if (m) {
    const i = fake.memories.findIndex((x) => x.id === m[1]);
    if (i === -1) return json(404, { error: 'not_found', message: 'gone' });
    if (method === 'PATCH') { fake.memories[i] = { ...fake.memories[i], text: body.text, updatedAt: 999 }; return json(200, { item: fake.memories[i] }); }
    if (method === 'DELETE') { fake.memories.splice(i, 1); return json(200, { ok: true }); }
  }
  if (url === '/api/speak') return json(200, { available: false, voices: [] });
  return json(404, { error: 'not_found', message: url });
}

beforeEach(() => {
  seq = 0;
  fake = {
    settings: baseSettings(),
    memories: [{ id: 'chat1', text: 'I am writing a field guide to lichens.', source: 'chat', createdAt: 0, updatedAt: 0 }],
    patches: [],
    failPatch: false,
    calls: [],
  };
  vi.stubGlobal('fetch', vi.fn(handle));
  resetSettingsState();
  sessionStore.patch({ prefs: { ...DEFAULT_PREFS } });
  navigate('/settings/customize', { replace: true });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
});

const html = () => document.documentElement;

describe('applyPrefs', () => {
  it('writes theme, size, width, ink and lettering onto <html>', () => {
    const p: Prefs = { ...DEFAULT_PREFS, theme: 'dark', textSize: 'large', pageWidth: 760, inkColor: 'plum', aiLettering: 'sans' };
    applyPrefs(p);
    expect(html().dataset.theme).toBe('dark');
    expect(html().dataset.aiLettering).toBe('sans');
    expect(html().style.getPropertyValue('--text-size')).toBe('19px');
    expect(html().style.getPropertyValue('--column')).toBe('760px');
    expect(html().style.getPropertyValue('--ai-ink')).toBe('var(--ink-plum)');
  });

  it('resolves system theme from the device and follows its changes', () => {
    const hook: { listener?: () => void } = {};
    const mq = { matches: true, addEventListener: (_: string, f: () => void) => { hook.listener = f; }, removeEventListener: () => {} };
    vi.stubGlobal('matchMedia', vi.fn(() => mq));
    applyPrefs({ ...DEFAULT_PREFS, theme: 'system' });
    expect(html().dataset.theme).toBe('dark');
    mq.matches = false;
    hook.listener?.();
    expect(html().dataset.theme).toBe('light');
  });

  it('caches prefs on this device so the next boot paints the right theme', () => {
    applyPrefs({ ...DEFAULT_PREFS, theme: 'dark' });
    html().dataset.theme = 'light';
    expect(applyCachedPrefs()?.theme).toBe('dark');
    expect(html().dataset.theme).toBe('dark');
  });
});

describe('search matching', () => {
  it('matches word prefixes, accents and keywords', () => {
    expect(matchesQuery('dar the', 'Dark theme')).toBe(true);
    expect(matchesQuery('them', 'Theme', ['dark'])).toBe(true);
    expect(matchesQuery('cafe', 'Café notes')).toBe(true);
    expect(matchesQuery('heme', 'Theme')).toBe(false);
  });
});

describe('SettingsDialog', () => {
  it('loads settings and shows the requested section', async () => {
    render(<SettingsDialog section="appearance" />);
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    await waitFor(() => expect(fake.calls).toContain('GET /api/settings'));
    expect(screen.getByTestId('settings-section-appearance')).toBeTruthy();
    expect(screen.queryByTestId('settings-section-customize')).toBeNull();
  });

  it('applies a theme change at once and saves it shortly after', async () => {
    render(<SettingsDialog section="appearance" />);
    await waitFor(() => expect(fake.calls).toContain('GET /api/settings'));
    fireEvent.click(screen.getByTestId('set-theme-dark'));
    expect(html().dataset.theme).toBe('dark');
    expect(sessionStore.get().prefs.theme).toBe('dark');
    await waitFor(() => expect(fake.patches).toEqual([{ prefs: { theme: 'dark' } }]));
    expect(fake.settings.prefs.theme).toBe('dark');
  });

  it('batches quick changes into one save', async () => {
    render(<SettingsDialog section="appearance" />);
    await waitFor(() => expect(fake.calls).toContain('GET /api/settings'));
    fireEvent.click(screen.getByTestId('set-textSize-large'));
    fireEvent.click(screen.getByTestId('set-inkColor-teal'));
    fireEvent.change(screen.getByTestId('set-pageWidth'), { target: { value: '800' } });
    await act(() => flushPrefs());
    expect(fake.patches).toEqual([{ prefs: { textSize: 'large', inkColor: 'teal', pageWidth: 800 } }]);
    expect(html().style.getPropertyValue('--column')).toBe('800px');
  });

  it('puts the page back and shows one calm line when a save fails', async () => {
    render(<SettingsDialog section="appearance" />);
    await waitFor(() => expect(fake.calls).toContain('GET /api/settings'));
    fake.failPatch = true;
    fireEvent.click(screen.getByTestId('set-theme-dark'));
    expect(html().dataset.theme).toBe('dark');
    await act(() => flushPrefs());
    expect(html().dataset.theme).toBe('light');
    expect(sessionStore.get().prefs.theme).toBe('system');
    expect(screen.getByTestId('settings-notice').textContent).toMatch(/did not save/);
  });

  it('search filters sections and rows, and says when nothing matches', async () => {
    render(<SettingsDialog section="customize" />);
    await waitFor(() => expect(fake.calls).toContain('GET /api/settings'));
    const search = screen.getByTestId('settings-search');

    fireEvent.change(search, { target: { value: 'dark' } });
    const app = screen.getByTestId('settings-section-appearance');
    expect(within(app).getByText('Theme')).toBeTruthy();
    expect(within(app).queryByText('Text size')).toBeNull();
    expect(screen.queryByTestId('settings-section-customize')).toBeNull();
    expect(screen.getByTestId('settings-nav-appearance')).toBeTruthy();
    expect(screen.queryByTestId('settings-nav-help')).toBeNull();

    fireEvent.change(search, { target: { value: 'api key' } });
    expect(screen.getByTestId('settings-section-ai')).toBeTruthy();
    expect(screen.queryByTestId('settings-section-profile')).toBeNull();

    // The local command-line tools are found by name.
    fireEvent.change(search, { target: { value: 'claude' } });
    expect(screen.getByTestId('settings-section-ai')).toBeTruthy();
    expect(screen.queryByTestId('settings-section-appearance')).toBeNull();

    fireEvent.change(search, { target: { value: 'zzzz' } });
    expect(screen.getByTestId('settings-no-results')).toBeTruthy();

    // Escape clears the search first.
    fireEvent.keyDown(search, { key: 'Escape' });
    expect((search as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('settings-section-customize')).toBeTruthy();
  });

  it('search also finds what is saved in About you', async () => {
    render(<SettingsDialog section="customize" />);
    await waitFor(() => expect(fake.calls).toContain('GET /api/memory'));
    fireEvent.change(screen.getByTestId('settings-search'), { target: { value: 'lichens' } });
    const sec = await screen.findByTestId('settings-section-about-you');
    expect(within(sec).getByText('I am writing a field guide to lichens.')).toBeTruthy();
  });

  it('closing goes back to the note it was opened from', async () => {
    navigate('/settings/help?from=note-123', { replace: true });
    render(<SettingsDialog section="help" />);
    fireEvent.click(screen.getByTestId('settings-close'));
    expect(window.location.pathname).toBe('/n/note-123');
  });
});

describe('About you', () => {
  it('shows every item, marks chat-saved ones, and adds, edits and deletes', async () => {
    render(<SettingsDialog section="about-you" />);
    const sec = await screen.findByTestId('memory-section');
    await within(sec).findByText('I am writing a field guide to lichens.');
    expect(within(sec).getByText('Saved from chat')).toBeTruthy();

    // add
    fireEvent.change(screen.getByTestId('memory-input'), { target: { value: 'I like blunt feedback.' } });
    fireEvent.click(screen.getByTestId('memory-add'));
    await within(sec).findByText('I like blunt feedback.');
    expect(fake.memories.map((m) => m.text)).toContain('I like blunt feedback.');
    expect((screen.getByTestId('memory-input') as HTMLTextAreaElement).value).toBe('');

    // edit
    const items = screen.getAllByTestId('memory-item');
    fireEvent.click(within(items[1]).getByTestId('memory-edit'));
    fireEvent.change(screen.getByTestId('memory-edit-input'), { target: { value: 'I like direct feedback.' } });
    fireEvent.click(screen.getByTestId('memory-save'));
    await within(sec).findByText('I like direct feedback.');
    expect(fake.memories[1].text).toBe('I like direct feedback.');

    // delete, undo, delete for real
    fireEvent.click(within(screen.getAllByTestId('memory-item')[0]).getByTestId('memory-delete'));
    expect(within(sec).queryByText('I am writing a field guide to lichens.')).toBeNull();
    fireEvent.click(screen.getByTestId('memory-undo'));
    expect(within(sec).getByText('I am writing a field guide to lichens.')).toBeTruthy();
    expect(fake.memories).toHaveLength(2);

    fireEvent.click(within(screen.getAllByTestId('memory-item')[0]).getByTestId('memory-delete'));
    await waitFor(() => expect(fake.memories.map((m) => m.id)).not.toContain('chat1'), { timeout: 7000 });
  }, 15000);

  it('a pending delete still happens when the dialog closes', async () => {
    const { unmount } = render(<SettingsDialog section="about-you" />);
    const sec = await screen.findByTestId('memory-section');
    await within(sec).findByText('I am writing a field guide to lichens.');
    fireEvent.click(screen.getByTestId('memory-delete'));
    unmount();
    await waitFor(() => expect(fake.memories).toHaveLength(0));
  });

  it('refuses an over-long item before sending it', async () => {
    render(<SettingsDialog section="about-you" />);
    await screen.findByTestId('memory-section');
    fireEvent.change(screen.getByTestId('memory-input'), { target: { value: 'x'.repeat(1001) } });
    fireEvent.click(screen.getByTestId('memory-add'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/1000/);
    expect(fake.calls.filter((c) => c === 'POST /api/memory')).toHaveLength(0);
  });
});

describe('AI: own key', () => {
  it('saves a key, then only ever shows its hint', async () => {
    render(<SettingsDialog section="ai" />);
    const input = await screen.findByTestId('own-key-input');
    const KEY = 'sk-live-0123456789abcdefWXYZ';
    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.change(screen.getByTestId('own-model-input'), { target: { value: 'my-model' } });
    fireEvent.click(screen.getByTestId('own-key-save'));
    const state = await screen.findByTestId('own-key-state');
    expect(state.textContent).toContain('…WXYZ');
    expect(fake.patches.at(-1)).toEqual({ openaiKey: KEY, openaiBaseUrl: null, openaiModel: 'my-model' });
    expect(screen.queryByTestId('own-key-input')).toBeNull();
    expect(document.body.innerHTML).not.toContain('0123456789abcdef');

    fireEvent.click(screen.getByTestId('own-key-remove'));
    await screen.findByTestId('own-key-input');
    expect(fake.patches.at(-1)).toEqual({ openaiKey: null });
  });

  it('has no "Sign out" on a device that signs in automatically', async () => {
    const auth = { needsSetup: false, setupNeedsToken: false, signups: 'invite' as const, password: true as const, pairing: true as const, role: 'owner' as const, hasPassword: false };
    sessionStore.patch({ auth: { ...auth, autoSignIn: true, signInMode: 'home' } });
    const { unmount } = render(<SettingsDialog section="profile" />);
    expect((await screen.findByTestId('set-auto-signin')).textContent).toBe('This device signs you in automatically.');
    expect(screen.queryByTestId('set-signout')).toBeNull();
    unmount();
    sessionStore.patch({ auth: { ...auth, autoSignIn: false } });
    render(<SettingsDialog section="profile" />);
    expect(await screen.findByTestId('set-signout')).toBeTruthy();
    sessionStore.patch({ auth: null });
  });

  it('shows usage as used of limit, without blocking anything', async () => {
    render(<SettingsDialog section="usage" />);
    expect((await screen.findByTestId('usage-used')).textContent).toBe('12');
    expect(screen.getByTestId('usage-limit').textContent).toBe('100');
    expect(screen.getByRole('meter')).toBeTruthy();
  });
});
