import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { startFakeMcp, fakeCatalogEntry, writeExtraCatalog, connectViaOAuth, type FakeMcp } from '../helpers/fakeMcp';
import { getConnectorRuntime } from '../../server/connectors/index';
import { resetRefreshLocks } from '../../server/connectors/oauth';
import type { ConnectionView, ConnectorsResponse } from '../../shared/connectors';

let fake: FakeMcp;
let manualFake: FakeMcp;
let t: TestServer;
let catalog: { file: string; cleanup(): void };
let owner: TestClient;
let member: TestClient;

beforeAll(async () => {
  fake = await startFakeMcp({ auth: 'oauth' });
  manualFake = await startFakeMcp({ auth: 'oauth' });
  catalog = writeExtraCatalog([
    fakeCatalogEntry(fake),
    fakeCatalogEntry(manualFake, 'fake-manual', {
      name: 'Fake Manual',
      oauth: { registration: 'manual', authorizationParams: { access_type: 'offline' } },
    }),
  ]);
  t = await startTestServer({ CONNECTORS_EXTRA_CATALOG: catalog.file, CONNECTORS_ALLOW_LOOPBACK: '1' });
  owner = await t.login('owner@example.com'); // first account: the owner
  member = await t.login('member@example.com');
});

afterAll(async () => {
  await t?.close();
  await fake?.close();
  await manualFake?.close();
  catalog?.cleanup();
});

async function connectionFor(client: TestClient, connectorId: string): Promise<ConnectionView | undefined> {
  const r = await client.get<ConnectorsResponse>('/api/connectors');
  return r.body.connections.find((c) => c.connectorId === connectorId);
}

describe('OAuth connect (dynamic registration + PKCE)', () => {
  it('runs a full round trip against the fake server', async () => {
    const regsBefore = fake.registrations;
    const start = await owner.post('/api/connectors/fake-notes/connect');
    expect(start.status).toBe(200);
    expect(start.body.status).toBe('authorize');
    const authUrl = new URL(start.body.authorizationUrl);
    expect(authUrl.origin).toBe(fake.origin);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
    expect(authUrl.searchParams.get('state')).toBeTruthy();
    expect(authUrl.searchParams.get('redirect_uri')).toBe(`${t.config.publicUrl}/api/connectors/oauth/callback`);
    expect(fake.registrations).toBe(regsBefore + 1);

    const vendor = await fetch(authUrl, { redirect: 'manual' });
    expect(vendor.status).toBe(302);
    const back = new URL(vendor.headers.get('location')!);
    expect(back.pathname).toBe('/api/connectors/oauth/callback');

    const cb = await owner.fetch(back.pathname + back.search);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/settings/apps?connected=fake-notes');

    const conn = await connectionFor(owner, 'fake-notes');
    expect(conn).toBeTruthy();
    expect(conn!.status).toBe('connected');
    expect(conn!.authKind).toBe('oauth');
    expect(conn!.reviewed).toBe(true);
    expect(conn!.access).toBe('read');
    const effects = Object.fromEntries(conn!.tools.map((x) => [x.name, x.effect]));
    expect(effects).toEqual({ search_notes: 'read', create_page: 'write', delete_page: 'destructive' });
    const search = conn!.tools.find((x) => x.name === 'search_notes')!;
    expect(search).toMatchObject({ exposed: true, autoRun: true, title: 'Search notes' });
    expect(conn!.tools.find((x) => x.name === 'create_page')).toMatchObject({ exposed: false, autoRun: false });

    // Credentials are sealed: no token in plaintext anywhere in the row.
    const row = t.ctx.db.prepare('SELECT * FROM connector_connections WHERE id = ?').get(conn!.id) as Record<string, unknown>;
    expect(String(row.credentials_sealed)).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toMatch(/fake_at_|fake_rt_|fake_client_/);
    // The API never shows credentials either.
    const list = await owner.get('/api/connectors');
    expect(JSON.stringify(list.body)).not.toMatch(/fake_at_|fake_rt_|credentials/);
    // The flow is gone (single use).
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM connector_oauth_flows').get() as { n: number }).n).toBe(0);
  });

  it('runs the read tool through the runtime', async () => {
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    const rt = getConnectorRuntime();
    const tools = await rt.toolsForUser(t.ctx, owner.userId);
    expect(tools.map((b) => b.exposedName)).toEqual(['fake_notes__search_notes']);
    expect(tools[0]).toMatchObject({ connectionId: conn.id, connectorId: 'fake-notes', toolName: 'search_notes', effect: 'read', reviewed: true });
    expect(tools[0].spec.description).toMatch(/^\[Fake Notes\] /);
    expect(tools[0].spec.parameters).toMatchObject({ type: 'object', properties: { query: { type: 'string' } } });
    const r = await rt.callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'moss' });
    expect(r.ok).toBe(true);
    expect(r.text).toBe('Found: Field notes about moss');
    expect(r.sources).toEqual([{ url: 'https://fake.example/notes/1', title: 'Field notes' }]);
    expect(fake.calls.at(-1)).toEqual({ tool: 'search_notes', args: { query: 'moss' } });
  });

  it('refuses a replayed state', async () => {
    const start = await owner.post('/api/connectors/fake-notes/connect');
    const vendor = await fetch(start.body.authorizationUrl, { redirect: 'manual' });
    const back = new URL(vendor.headers.get('location')!);
    const first = await owner.fetch(back.pathname + back.search);
    expect(first.headers.get('location')).toBe('/settings/apps?connected=fake-notes');
    const again = await owner.fetch(back.pathname + back.search);
    expect(again.status).toBe(302);
    expect(again.headers.get('location')).toBe('/settings/apps?connect_error=oauth_failed');
  });

  it('refuses a callback from a different signed-in user', async () => {
    const start = await owner.post('/api/connectors/fake-notes/connect');
    const vendor = await fetch(start.body.authorizationUrl, { redirect: 'manual' });
    const back = new URL(vendor.headers.get('location')!);
    const cb = await member.fetch(back.pathname + back.search);
    expect(cb.headers.get('location')).toBe('/settings/apps?connect_error=oauth_failed');
    expect(await connectionFor(member, 'fake-notes')).toBeUndefined();
    // The owner can't finish it either: the flow was used up.
    const late = await owner.fetch(back.pathname + back.search);
    expect(late.headers.get('location')).toBe('/settings/apps?connect_error=oauth_failed');
  });

  it('sends a signed-out callback to sign-in', async () => {
    const cb = await t.anon.fetch('/api/connectors/oauth/callback?code=x&state=y');
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/signin');
  });

  it('reports a vendor error', async () => {
    const start = await member.post('/api/connectors/fake-notes/connect');
    const state = new URL(start.body.authorizationUrl).searchParams.get('state')!;
    const cb = await member.fetch(`/api/connectors/oauth/callback?error=access_denied&state=${encodeURIComponent(state)}`);
    expect(cb.headers.get('location')).toBe('/settings/apps?connect_error=oauth_failed');
    const conn = await connectionFor(member, 'fake-notes');
    expect(conn?.status).toBe('needs_auth');
    expect(conn?.lastError).toMatch(/access_denied/);
  });
});

describe('token refresh', () => {
  it('refreshes once on a 401 and succeeds', async () => {
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    const before = fake.tokensIssued;
    fake.expireAccessTokens();
    const r = await getConnectorRuntime().callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'a' });
    expect(r.ok).toBe(true);
    expect(fake.tokensIssued).toBe(before + 1);
    expect((await connectionFor(owner, 'fake-notes'))!.status).toBe('connected');
  });

  it('shares one refresh across ten concurrent calls', async () => {
    resetRefreshLocks();
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    const before = fake.tokensIssued;
    fake.expireAccessTokens();
    const rt = getConnectorRuntime();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      rt.callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: `q${i}` })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(fake.tokensIssued).toBe(before + 1);
  });

  it('refreshes ahead of expiry without a 401', async () => {
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    // Pretend the token was issued long ago.
    const { loadCredentials, saveCredentials } = await import('../../server/connectors/store');
    const row = t.ctx.db.prepare('SELECT * FROM connector_connections WHERE id = ?').get(conn.id) as never;
    const creds = loadCredentials(t.ctx, row)!;
    if (creds.kind !== 'oauth') throw new Error('expected oauth');
    saveCredentials(t.ctx, conn.id, { ...creds, tokens: { ...creds.tokens, obtainedAt: Date.now() - 3_600_000 } });
    const before = fake.tokensIssued;
    const r = await getConnectorRuntime().callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'b' });
    expect(r.ok).toBe(true);
    expect(fake.tokensIssued).toBe(before + 1);
  });

  it('keeps the sign-in when the vendor is briefly down during a refresh', async () => {
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    fake.expireAccessTokens();
    fake.tokenEndpointDown = true;
    try {
      const r = await getConnectorRuntime().callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'd' });
      expect(r).toMatchObject({ ok: false, text: 'Could not reach Fake Notes.' });
      const mid = (await connectionFor(owner, 'fake-notes'))!;
      expect(mid.status).toBe('connected');
      expect(mid.lastError).toBeTruthy();
    } finally {
      fake.tokenEndpointDown = false;
    }
    const before = fake.tokensIssued;
    const ok = await getConnectorRuntime().callTool(t.ctx, owner.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'e' });
    expect(ok.ok).toBe(true);
    expect(fake.tokensIssued).toBe(before + 1);
  });

  it('marks the connection needs_auth when the refresh token is gone', async () => {
    const res = await connectViaOAuth(member, 'fake-notes');
    expect(res.headers.get('location')).toBe('/settings/apps?connected=fake-notes');
    const conn = (await connectionFor(member, 'fake-notes'))!;
    fake.expireAccessTokens();
    fake.revokeRefreshTokens();
    const r = await getConnectorRuntime().callTool(t.ctx, member.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'c' });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/sign in again/);
    const after = (await connectionFor(member, 'fake-notes'))!;
    expect(after.status).toBe('needs_auth');
    expect(after.lastError).toBeTruthy();
    expect(await getConnectorRuntime().toolsForUser(t.ctx, member.userId)).toEqual([]);
  });
});

describe('manually registered clients', () => {
  it('asks for a client first, lets only the owner save one, then signs in with it', async () => {
    const first = await member.post('/api/connectors/fake-manual/connect');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ status: 'needs_client', redirectUri: `${t.config.publicUrl}/api/connectors/oauth/callback` });

    const list0 = await owner.get<ConnectorsResponse>('/api/connectors');
    const entry0 = list0.body.catalog.find((e) => e.id === 'fake-manual')!;
    expect(entry0).toMatchObject({ clientRegistration: 'manual', clientConfigured: false });

    const denied = await member.put('/api/connectors/fake-manual/client', { clientId: 'nope' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('owner_only');

    const notManual = await owner.put('/api/connectors/fake-notes/client', { clientId: 'x' });
    expect(notManual.status).toBe(400);

    manualFake.addClient({ client_id: 'owner-client', client_secret: 'owner-secret', redirect_uris: [first.body.redirectUri] });
    const saved = await owner.put('/api/connectors/fake-manual/client', { clientId: 'owner-client', clientSecret: 'owner-secret' });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ok: true });
    const stored = t.ctx.db.prepare("SELECT * FROM connector_clients WHERE connector_id = 'fake-manual'").get() as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain('owner-secret');

    const list1 = await member.get<ConnectorsResponse>('/api/connectors');
    expect(list1.body.catalog.find((e) => e.id === 'fake-manual')!.clientConfigured).toBe(true);
    expect(JSON.stringify(list1.body)).not.toContain('owner-secret');

    const regs = manualFake.registrations;
    const start = await member.post('/api/connectors/fake-manual/connect');
    expect(start.body.status).toBe('authorize');
    const authUrl = new URL(start.body.authorizationUrl);
    expect(authUrl.searchParams.get('client_id')).toBe('owner-client');
    expect(authUrl.searchParams.get('access_type')).toBe('offline');
    const vendor = await fetch(authUrl, { redirect: 'manual' });
    const back = new URL(vendor.headers.get('location')!);
    const cb = await member.fetch(back.pathname + back.search);
    expect(cb.headers.get('location')).toBe('/settings/apps?connected=fake-manual');
    expect(manualFake.registrations).toBe(regs); // no dynamic registration
    expect((await connectionFor(member, 'fake-manual'))!.status).toBe('connected');

    const del = await owner.del('/api/connectors/fake-manual/client');
    expect(del.status).toBe(204);
  });
});

describe('disconnect', () => {
  it('removes the connection and its pending flows', async () => {
    const start = await owner.post('/api/connectors/fake-notes/connect');
    expect(start.body.status).toBe('authorize');
    const conn = (await connectionFor(owner, 'fake-notes'))!;
    const flows = () => (t.ctx.db.prepare('SELECT COUNT(*) AS n FROM connector_oauth_flows WHERE connection_id = ?').get(conn.id) as { n: number }).n;
    expect(flows()).toBe(1);
    const del = await owner.del(`/api/connections/${conn.id}`);
    expect(del.status).toBe(204);
    expect(flows()).toBe(0);
    expect(await connectionFor(owner, 'fake-notes')).toBeUndefined();
    const again = await owner.del(`/api/connections/${conn.id}`);
    expect(again.status).toBe(404);
  });
});
