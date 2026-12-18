import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { startFakeMcp, connectViaOAuth, type FakeMcp } from '../helpers/fakeMcp';
import { getConnectorRuntime } from '../../server/connectors/index';
import { needsApproval } from '../../server/connectors/contract';
import {
  assertCustomServerUrl, assertServerUrl, BlockedFetchError, guardedFetch, isPrivateAddress, oauthAvailable,
} from '../../server/connectors/urls';
import { StoredOAuthProvider } from '../../server/connectors/oauth';
import type { ConnectorsResponse, ConnectionView } from '../../shared/connectors';

let aux: Server;
let auxUrl: string;

beforeAll(async () => {
  aux = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }); res.end(); return; }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      const chunk = Buffer.alloc(256 * 1024, 97);
      for (let i = 0; i < 12; i++) res.write(chunk);
      res.end();
      return;
    }
    res.end('ok');
  });
  await new Promise<void>((r) => aux.listen(0, '127.0.0.1', () => r()));
  auxUrl = `http://127.0.0.1:${(aux.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => aux.close(() => r())); });

describe('server URL rules', () => {
  const off = { allowLoopback: false };
  const on = { allowLoopback: true };
  const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return (e as { code?: string }).code; } };

  it('accepts https and refuses everything else', () => {
    expect(code(() => assertServerUrl('https://mcp.example.com/mcp', off))).toBe('ok');
    expect(code(() => assertServerUrl('http://10.0.0.1/mcp', off))).toBe('bad_url');
    expect(code(() => assertServerUrl('http://mcp.example.com/mcp', on))).toBe('bad_url');
    expect(code(() => assertServerUrl('https://user:pw@mcp.example.com/mcp', off))).toBe('bad_url');
    expect(code(() => assertServerUrl('https://mcp.example.com/mcp#x', off))).toBe('bad_url');
    expect(code(() => assertServerUrl('ftp://mcp.example.com/', off))).toBe('bad_url');
    expect(code(() => assertServerUrl(`https://e.com/${'a'.repeat(2050)}`, off))).toBe('bad_url');
    expect(code(() => assertServerUrl('not a url', off))).toBe('bad_url');
    expect(code(() => assertServerUrl('http://127.0.0.1:9/mcp', off))).toBe('bad_url');
    expect(code(() => assertServerUrl('http://127.0.0.1:9/mcp', on))).toBe('ok');
    expect(code(() => assertServerUrl('http://localhost:9/mcp', on))).toBe('ok');
  });

  it('knows private addresses', () => {
    for (const a of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '100.64.0.1', '172.16.5.4', '172.31.255.255', '192.168.1.1',
      '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
  });

  it('refuses a hostname that resolves to loopback unless the flag is on', async () => {
    await expect(assertCustomServerUrl('https://localhost/mcp', off)).rejects.toMatchObject({ code: 'bad_url' });
    await expect(assertCustomServerUrl('https://127.0.0.1/mcp', off)).rejects.toMatchObject({ code: 'bad_url' });
    await expect(assertCustomServerUrl('https://[::1]/mcp', off)).rejects.toMatchObject({ code: 'bad_url' });
    await expect(assertCustomServerUrl('https://localhost/mcp', on)).resolves.toBeInstanceOf(URL);
  });

  it('knows when OAuth is available', () => {
    expect(oauthAvailable({ publicUrl: 'https://notes.example.com' })).toBe(true);
    expect(oauthAvailable({ publicUrl: 'http://localhost:5173' })).toBe(true);
    expect(oauthAvailable({ publicUrl: 'http://127.0.0.1:8787' })).toBe(true);
    expect(oauthAvailable({ publicUrl: 'http://notes.example.com' })).toBe(false);
  });
});

describe('guardedFetch', () => {
  it('blocks private hosts for custom servers', async () => {
    const f = guardedFetch({ custom: true, allowLoopback: false });
    await expect(f(`${auxUrl}/`)).rejects.toBeInstanceOf(BlockedFetchError);
    await expect(f('https://127.0.0.1:1/')).rejects.toBeInstanceOf(BlockedFetchError);
  });

  it('refuses plain http unless loopback is allowed', async () => {
    await expect(guardedFetch({ custom: false, allowLoopback: false })(`${auxUrl}/`)).rejects.toBeInstanceOf(BlockedFetchError);
    const res = await guardedFetch({ custom: false, allowLoopback: true })(`${auxUrl}/`);
    expect(await res.text()).toBe('ok');
  });

  it('does not follow redirects for custom servers', async () => {
    const res = await guardedFetch({ custom: true, allowLoopback: true })(`${auxUrl}/redirect`);
    expect(res.status).toBe(302);
  });

  it('keeps custom-server OAuth on one origin', async () => {
    const f = guardedFetch({ custom: true, allowLoopback: true, sameOrigin: 'https://mcp.example.com' });
    await expect(f(`${auxUrl}/`)).rejects.toBeInstanceOf(BlockedFetchError);
  });

  it('caps the body at 2 MB', async () => {
    const res = await guardedFetch({ custom: false, allowLoopback: true })(`${auxUrl}/big`);
    await expect(res.text()).rejects.toThrow();
  });

  it('refuses a custom server sign-in page on another origin', () => {
    const p = new StoredOAuthProvider({
      redirectUrl: 'http://localhost/cb', publicUrl: 'http://localhost', mode: 'interactive', manual: null, data: {}, now: Date.now,
      target: { id: 'custom-x', name: 'X', url: 'https://mcp.example.com/mcp', reviewed: false, entry: null, custom: {} as never },
    });
    expect(() => p.redirectToAuthorization(new URL('https://evil.example/authorize'))).toThrow(BlockedFetchError);
    p.redirectToAuthorization(new URL('https://mcp.example.com/authorize'));
    expect(p.authorizationUrl?.href).toBe('https://mcp.example.com/authorize');
  });
});

describe('custom servers (owner-added, unreviewed)', () => {
  let fake: FakeMcp;
  let open: FakeMcp;
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;

  beforeAll(async () => {
    fake = await startFakeMcp({ auth: 'oauth' });
    open = await startFakeMcp({ auth: 'none' });
    t = await startTestServer({ CONNECTORS_ALLOW_LOOPBACK: '1' });
    owner = await t.login('owner@example.com');
    member = await t.login('member@example.com');
  });
  afterAll(async () => {
    await t?.close();
    await fake?.close();
    await open?.close();
  });

  it('only the owner adds or removes them, and bad URLs are refused', async () => {
    const denied = await member.post('/api/connectors/custom', { name: 'Mine', url: fake.url });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('owner_only');
    for (const url of ['http://10.0.0.1/mcp', 'https://user:pw@x.example/mcp', 'ftp://x.example/', 'nope']) {
      const r = await owner.post('/api/connectors/custom', { name: 'Bad', url });
      expect(r.status, url).toBe(400);
      expect(r.body.error, url).toBe('bad_url');
    }
    expect((await owner.post('/api/connectors/custom', { name: '', url: fake.url })).status).toBe(400);
  });

  it('connects through OAuth on the server\'s own origin; every tool is unreviewed', async () => {
    const created = await owner.post('/api/connectors/custom', { name: 'My Notes', url: fake.url });
    expect(created.status).toBe(201);
    const server = created.body.server;
    expect(server).toMatchObject({ name: 'My Notes', url: fake.url, reviewed: false, monogram: 'Mn' });
    expect(server.id).toMatch(/^custom-[0-9a-f-]{36}$/);
    const dup = await owner.post('/api/connectors/custom', { name: 'Again', url: fake.url });
    expect(dup.status).toBe(409);

    const list = await member.get<ConnectorsResponse>('/api/connectors');
    expect(list.body.custom.map((c) => c.id)).toEqual([server.id]);

    const cb = await connectViaOAuth(member, server.id);
    expect(cb.headers.get('location')).toBe(`/settings/apps?connected=${server.id}`);
    const conn = (await member.get<ConnectorsResponse>('/api/connectors')).body.connections.find((c) => c.connectorId === server.id)!;
    expect(conn).toMatchObject({ status: 'connected', reviewed: false, name: 'My Notes', authKind: 'oauth' });
    expect(conn.tools.every((x) => !x.autoRun)).toBe(true);

    const bindings = await getConnectorRuntime().toolsForUser(t.ctx, member.userId);
    expect(bindings).toHaveLength(1); // read access: search_notes only
    expect(bindings[0]).toMatchObject({ reviewed: false, effect: 'read', toolName: 'search_notes' });
    expect(needsApproval(bindings[0])).toBe(true); // unreviewed: even reads ask first
    const r = await getConnectorRuntime().callTool(t.ctx, member.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'q' });
    expect(r.ok).toBe(true);
  });

  it('connects a server that needs no sign-in straight away', async () => {
    const created = await owner.post('/api/connectors/custom', { name: 'Open Notes', url: open.url });
    const c = await owner.post(`/api/connectors/${created.body.server.id}/connect`);
    expect(c.body.status).toBe('connected');
    expect(c.body.connection).toMatchObject({ authKind: 'none', reviewed: false });
  });

  it('removing one deletes everyone\'s connections to it', async () => {
    const list = await owner.get<ConnectorsResponse>('/api/connectors');
    const notes = list.body.custom.find((c) => c.name === 'My Notes')!;
    expect((await member.del(`/api/connectors/custom/${notes.id}`)).status).toBe(403);
    const del = await owner.del(`/api/connectors/custom/${notes.id}`);
    expect(del.status).toBe(204);
    const after = await member.get<ConnectorsResponse>('/api/connectors');
    expect(after.body.custom.some((c) => c.id === notes.id)).toBe(false);
    expect(after.body.connections.some((c: ConnectionView) => c.connectorId === notes.id)).toBe(false);
    expect((await owner.del(`/api/connectors/custom/${notes.id}`)).status).toBe(404);
    expect((await member.post(`/api/connectors/${notes.id}/connect`)).status).toBe(404);
  });
});

describe('production without the loopback flag', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer({ NODE_ENV: 'production', ENABLE_DEV_LOGIN: '1', SESSION_SECRET: 'x'.repeat(40), PUBLIC_URL: 'https://notes.example.com' });
  });
  afterAll(async () => { await t?.close(); });

  it('refuses a custom server whose name resolves to 127.0.0.1', async () => {
    const owner = await t.login('owner@example.com');
    for (const url of ['https://localhost/mcp', 'https://127.0.0.1/mcp', 'http://127.0.0.1:8080/mcp']) {
      const r = await owner.post('/api/connectors/custom', { name: 'Local', url });
      expect(r.status, url).toBe(400);
      expect(r.body.error, url).toBe('bad_url');
    }
  });
});
