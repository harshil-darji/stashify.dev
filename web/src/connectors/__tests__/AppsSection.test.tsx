// @vitest-environment jsdom
// OWNER: Slice E (web connect apps). Settings › Connect apps against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  CONNECTORS_CHANNEL, CONNECT_POPUP_NAME, inkFor, monogramFor,
  type CatalogEntryView, type ConnectionView, type ConnectorsResponse, type CustomServerView,
} from '../../../../shared/connectors';
import { AppsSection } from '../../settings/sections/AppsSection';
import { FakeBroadcastChannel } from './fakeChannel';

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let routes: ((c: Call) => Response | Promise<Response> | undefined)[];
let listResponse: ConnectorsResponse;

const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

function entry(o: Partial<CatalogEntryView> & Pick<CatalogEntryView, 'id' | 'name'>): CatalogEntryView {
  return {
    description: `${o.name} for your notes.`, category: 'work', url: `https://mcp.example/${o.id}`, docsUrl: `https://docs.example/${o.id}`,
    auth: 'oauth', pasteToken: null, clientRegistration: 'dynamic', clientConfigured: true,
    monogram: monogramFor(o.name), ink: inkFor(o.id), reviewed: true, ...o,
  };
}

function connection(o: Partial<ConnectionView> & Pick<ConnectionView, 'id' | 'connectorId' | 'name'>): ConnectionView {
  return {
    reviewed: true, status: 'connected', accountLabel: null, authKind: 'oauth', access: 'read', tools: [], toolsFetchedAt: 1,
    lastError: null, createdAt: 1, updatedAt: 1, ...o,
  };
}

const CATALOG: CatalogEntryView[] = [
  entry({ id: 'linear', name: 'Linear', pasteToken: { label: 'API key', hint: 'Make one in Linear settings.', helpUrl: 'https://linear.example/keys' } }),
  entry({ id: 'deepwiki', name: 'DeepWiki', category: 'research', auth: 'none', clientRegistration: null }),
  entry({ id: 'github', name: 'GitHub', category: 'code', auth: 'token', clientRegistration: null, pasteToken: { label: 'Token', hint: 'A fine-grained token.', helpUrl: null } }),
  entry({ id: 'gcal', name: 'Google Calendar', category: 'meetings', clientRegistration: 'manual', clientConfigured: false }),
];

const CUSTOM: CustomServerView = {
  id: 'custom-1', name: 'Team Wiki', url: 'https://wiki.example/mcp', createdAt: 1, monogram: 'Tw', ink: 'teal', reviewed: false,
};

function base(o: Partial<ConnectorsResponse> = {}): ConnectorsResponse {
  return {
    catalog: CATALOG, custom: [CUSTOM], connections: [], redirectUri: 'https://notes.example/api/connectors/oauth/callback',
    oauthAvailable: true, isOwner: true, ...o,
  };
}

const tile = (id: string) => document.querySelector(`[data-testid="app-tile"][data-connector="${id}"]`) as HTMLElement;

let openSpy: ReturnType<typeof vi.fn>;
let popupWin: { opener: unknown; closed: boolean; location: { href: string }; close: ReturnType<typeof vi.fn> };

beforeEach(() => {
  calls = [];
  routes = [];
  listResponse = base();
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  popupWin = { opener: {}, closed: false, location: { href: 'about:blank' }, close: vi.fn() };
  openSpy = vi.fn(() => popupWin);
  vi.stubGlobal('open', openSpy);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { method: init.method ?? 'GET', url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    for (const r of routes) {
      const res = await r(c);
      if (res) return res;
    }
    if (c.method === 'GET' && c.url === '/api/connectors') return json(200, listResponse);
    return json(404, { error: 'not_found', message: 'nope' });
  }));
  window.history.replaceState(null, '', '/settings/apps');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.name = '';
});

async function renderLoaded() {
  render(<AppsSection />);
  await waitFor(() => expect(tile('linear')).toBeTruthy());
}

describe('AppsSection', () => {
  it('renders monogram tiles grouped by category, with the action for each sign-in kind', async () => {
    await renderLoaded();
    expect(screen.getByTestId('apps-group-research')).toBeTruthy();
    expect(screen.getByTestId('apps-group-custom')).toBeTruthy();
    // monogram, no images
    expect(tile('linear').querySelector('.apps-mono')!.textContent).toBe('Li');
    expect(document.querySelectorAll('[data-testid="apps-section"] img')).toHaveLength(0);
    // oauth dynamic + token alternative
    expect(within(tile('linear')).getByTestId('app-signin').textContent).toBe('Sign in');
    expect(within(tile('linear')).getByTestId('app-paste-token')).toBeTruthy();
    // no auth
    expect(within(tile('deepwiki')).getByTestId('app-turn-on')).toBeTruthy();
    expect(within(tile('deepwiki')).queryByTestId('app-signin')).toBeNull();
    // token only
    expect(within(tile('github')).getByTestId('app-paste-token').textContent).toBe('Paste a token');
    expect(within(tile('github')).queryByTestId('app-signin')).toBeNull();
    // manual client, owner
    expect(within(tile('gcal')).getByTestId('app-add-client')).toBeTruthy();
    expect(within(tile('gcal')).queryByTestId('app-signin')).toBeNull();
    // custom, unreviewed
    expect(within(tile('custom-1')).getByTestId('app-connect')).toBeTruthy();
    expect(within(tile('custom-1')).getByTestId('app-unreviewed')).toBeTruthy();
    // docs link is safe
    const docs = within(tile('linear')).getByTestId('app-docs');
    expect(docs.getAttribute('href')).toBe('https://docs.example/linear');
    expect(docs.getAttribute('rel')).toBe('noreferrer noopener');
  });

  it('owner sees the client form with the redirect address; the secret is never prefilled', async () => {
    await renderLoaded();
    fireEvent.click(within(tile('gcal')).getByTestId('app-add-client'));
    const form = within(tile('gcal')).getByTestId('app-client-form');
    expect(within(form).getByTestId('app-redirect-uri').textContent).toBe('https://notes.example/api/connectors/oauth/callback');
    expect((within(form).getByTestId('app-client-secret') as HTMLInputElement).value).toBe('');
    expect((within(form).getByTestId('app-client-secret') as HTMLInputElement).type).toBe('password');
    routes.push((c) => (c.method === 'PUT' && c.url === '/api/connectors/gcal/client' ? json(200, { ok: true }) : undefined));
    fireEvent.change(within(form).getByTestId('app-client-id'), { target: { value: 'cid-123' } });
    fireEvent.change(within(form).getByTestId('app-client-secret'), { target: { value: 's3cret' } });
    fireEvent.click(within(form).getByTestId('app-client-save'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ clientId: 'cid-123', clientSecret: 's3cret' });
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThanOrEqual(2));
  });

  it('members never see the client form or the custom server form', async () => {
    listResponse = base({ isOwner: false });
    await renderLoaded();
    expect(within(tile('gcal')).getByTestId('app-ask-owner').textContent).toContain('Ask the owner to add a client for Google Calendar');
    expect(within(tile('gcal')).queryByTestId('app-add-client')).toBeNull();
    expect(screen.queryByTestId('app-client-form')).toBeNull();
    expect(screen.queryByTestId('apps-custom-form')).toBeNull();
    expect(screen.getByTestId('apps-custom-owner-only')).toBeTruthy();
    expect(within(tile('custom-1')).queryByTestId('app-remove-custom')).toBeNull();
    // members can still connect a custom server
    expect(within(tile('custom-1')).getByTestId('app-connect')).toBeTruthy();
  });

  it('without HTTPS, sign-in is explained and pasting a token stays available', async () => {
    listResponse = base({ oauthAvailable: false });
    await renderLoaded();
    expect(screen.getByTestId('apps-https').textContent).toContain('needs HTTPS');
    expect(within(tile('linear')).queryByTestId('app-signin')).toBeNull();
    expect(within(tile('linear')).getByTestId('app-https-note')).toBeTruthy();
    expect(within(tile('linear')).getByTestId('app-paste-token')).toBeTruthy();
  });

  it('connected apps come first with their status and access control', async () => {
    listResponse = base({
      connections: [
        connection({
          id: 'c1', connectorId: 'linear', name: 'Linear', accountLabel: 'Ada', access: 'write',
          tools: [
            { name: 'search_issues', title: null, description: 'Find issues', effect: 'read', exposed: true, autoRun: true },
            { name: 'create_issue', title: 'Create issue', description: 'Make one', effect: 'write', exposed: true, autoRun: false },
            { name: 'delete_issue', title: null, description: '', effect: 'destructive', exposed: true, autoRun: false },
          ],
        }),
        connection({ id: 'c2', connectorId: 'github', name: 'GitHub', status: 'needs_auth', authKind: 'token' }),
      ],
    });
    await renderLoaded();
    const group = screen.getByTestId('apps-group-connected');
    const tiles = within(group).getAllByTestId('app-tile');
    expect(tiles.map((t) => t.dataset.connector)).toEqual(['github', 'linear']);
    expect(within(tile('linear')).getByTestId('app-status').textContent).toBe('Connected · Ada');
    expect(within(tile('github')).getByTestId('app-status').textContent).toBe('Needs sign-in');
    expect(within(tile('github')).getByTestId('app-paste-token')).toBeTruthy();
    expect((within(tile('linear')).getByTestId('app-access-write') as HTMLInputElement).checked).toBe(true);
    const tools = within(tile('linear')).getAllByTestId('app-tool');
    expect(tools.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Reads'),
      expect.stringContaining('Makes changes'),
      expect.stringContaining('Deletes'),
    ]);
    expect(within(tile('linear')).getAllByTestId('app-tool-asks')).toHaveLength(2);
    // not in its category group too
    expect(screen.queryByTestId('apps-group-work')).toBeNull();
  });

  it('changing access PATCHes the connection; disconnect asks first, then DELETEs', async () => {
    listResponse = base({ connections: [connection({ id: 'c1', connectorId: 'linear', name: 'Linear', access: 'read' })] });
    routes.push((c) => (c.method === 'PATCH' && c.url === '/api/connections/c1'
      ? json(200, { connection: connection({ id: 'c1', connectorId: 'linear', name: 'Linear', access: (c.body as { access: 'write' }).access }) })
      : undefined));
    routes.push((c) => (c.method === 'DELETE' && c.url === '/api/connections/c1' ? new Response(null, { status: 204 }) : undefined));
    await renderLoaded();
    fireEvent.click(within(tile('linear')).getByTestId('app-access-write'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ access: 'write' }));
    await waitFor(() => expect((within(tile('linear')).getByTestId('app-access-write') as HTMLInputElement).checked).toBe(true));

    fireEvent.click(within(tile('linear')).getByTestId('app-disconnect'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(tile('linear')).getByTestId('app-disconnect-confirm'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/connections/c1')).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('apps-group-connected')).toBeNull());
    expect(within(tile('linear')).getByTestId('app-signin')).toBeTruthy();
    expect(screen.getByTestId('apps-notice').textContent).toContain('Disconnected Linear');
  });

  it('Sign in opens the popup inside the click and sends it to the authorization URL', async () => {
    routes.push((c) => (c.method === 'POST' && c.url === '/api/connectors/linear/connect'
      ? json(200, { status: 'authorize', authorizationUrl: 'https://linear.example/oauth/authorize?state=abc' })
      : undefined));
    await renderLoaded();
    fireEvent.click(within(tile('linear')).getByTestId('app-signin'));
    expect(openSpy).toHaveBeenCalledWith('about:blank', CONNECT_POPUP_NAME, expect.stringContaining('popup'));
    await waitFor(() => expect(popupWin.location.href).toBe('https://linear.example/oauth/authorize?state=abc'));
    expect(popupWin.opener).toBeNull();
    expect(screen.getByTestId('apps-notice').textContent).toContain('new window');
  });

  it('a "connected" message on the channel refetches and shows the result', async () => {
    await renderLoaded();
    const gets = () => calls.filter((c) => c.method === 'GET' && c.url === '/api/connectors').length;
    expect(gets()).toBe(1);
    listResponse = base({ connections: [connection({ id: 'c9', connectorId: 'linear', name: 'Linear' })] });
    await act(async () => {
      new FakeBroadcastChannel(CONNECTORS_CHANNEL).postMessage({ type: 'connected', connectorId: 'linear' });
    });
    expect(gets()).toBe(2);
    await waitFor(() => expect(within(tile('linear')).getByTestId('app-status').textContent).toBe('Connected'));
    expect(screen.getByTestId('apps-notice').textContent).toContain('Linear is connected.');
  });

  it('Turn on connects an app with no sign-in', async () => {
    routes.push((c) => (c.method === 'POST' && c.url === '/api/connectors/deepwiki/connect'
      ? json(200, { status: 'connected', connection: connection({ id: 'c3', connectorId: 'deepwiki', name: 'DeepWiki', authKind: 'none' }) })
      : undefined));
    await renderLoaded();
    fireEvent.click(within(tile('deepwiki')).getByTestId('app-turn-on'));
    await waitFor(() => expect(within(screen.getByTestId('apps-group-connected')).getByText('DeepWiki')).toBeTruthy());
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('pastes a token, and shows a calm error when it is rejected', async () => {
    let n = 0;
    routes.push((c) => {
      if (c.method !== 'POST' || c.url !== '/api/connectors/github/token') return undefined;
      n++;
      return n === 1
        ? json(400, { error: 'token_rejected', message: 'nope' })
        : json(200, { connection: connection({ id: 'c4', connectorId: 'github', name: 'GitHub', authKind: 'token', accountLabel: 'ada' }) });
    });
    await renderLoaded();
    fireEvent.click(within(tile('github')).getByTestId('app-paste-token'));
    const input = within(tile('github')).getByTestId('app-token-input') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: 'ghp_bad' } });
    fireEvent.click(within(tile('github')).getByTestId('app-token-save'));
    await waitFor(() => expect(within(tile('github')).getByTestId('app-error').textContent).toContain("didn't accept that token"));
    fireEvent.change(within(tile('github')).getByTestId('app-token-input'), { target: { value: 'ghp_good' } });
    fireEvent.click(within(tile('github')).getByTestId('app-token-save'));
    await waitFor(() => expect(within(tile('github')).getByTestId('app-status').textContent).toBe('Connected · ada'));
    expect(calls.filter((c) => c.url === '/api/connectors/github/token').map((c) => c.body)).toEqual([{ token: 'ghp_bad' }, { token: 'ghp_good' }]);
  });

  it('owner adds a custom server', async () => {
    routes.push((c) => (c.method === 'POST' && c.url === '/api/connectors/custom'
      ? json(201, { server: { ...CUSTOM, id: 'custom-2', name: 'Lab', url: 'https://lab.example/mcp' } })
      : undefined));
    await renderLoaded();
    expect(screen.getByTestId('apps-custom-note').textContent).toContain('Unreviewed: every action asks you first');
    fireEvent.change(screen.getByTestId('apps-custom-name'), { target: { value: 'Lab' } });
    fireEvent.change(screen.getByTestId('apps-custom-url'), { target: { value: 'ftp://lab.example' } });
    fireEvent.click(screen.getByTestId('apps-custom-add'));
    expect(screen.getByRole('alert').textContent).toContain('https://');
    fireEvent.change(screen.getByTestId('apps-custom-url'), { target: { value: 'https://lab.example/mcp' } });
    fireEvent.click(screen.getByTestId('apps-custom-add'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/connectors/custom')?.body).toEqual({ name: 'Lab', url: 'https://lab.example/mcp' }));
    await waitFor(() => expect(screen.getByTestId('apps-notice').textContent).toContain('Added Lab'));
  });

  it('search filters tiles by name and description', async () => {
    await renderLoaded();
    fireEvent.change(screen.getByTestId('apps-search'), { target: { value: 'calendar' } });
    expect(screen.getAllByTestId('app-tile').map((t) => t.dataset.connector)).toEqual(['gcal']);
    fireEvent.change(screen.getByTestId('apps-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('apps-no-match')).toBeTruthy();
  });

  it('back from sign-in in this tab: tells other tabs, shows a notice and strips the query', async () => {
    window.history.replaceState(null, '', '/settings/apps?from=n1&connected=linear');
    await renderLoaded();
    expect(FakeBroadcastChannel.posted).toEqual([{ name: CONNECTORS_CHANNEL, data: { type: 'connected', connectorId: 'linear' } }]);
    await waitFor(() => expect(screen.getByTestId('apps-notice').textContent).toContain('Linear is connected.'));
    expect(window.location.search).toBe('?from=n1');
  });

  it('back from sign-in inside the popup: tells the main tab and closes', async () => {
    window.history.replaceState(null, '', '/settings/apps?connect_error=oauth_failed');
    window.name = CONNECT_POPUP_NAME;
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(<AppsSection />);
    expect(close).toHaveBeenCalled();
    expect(FakeBroadcastChannel.posted[0].data).toEqual({ type: 'connect_error', connectorId: null, error: 'oauth_failed' });
    expect(screen.getByTestId('apps-popup-done').textContent).toContain('You can close this window.');
    expect(calls).toHaveLength(0);
  });
});
