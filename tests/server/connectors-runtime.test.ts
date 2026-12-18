import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { startFakeMcp, fakeCatalogEntry, writeExtraCatalog, type FakeMcp } from '../helpers/fakeMcp';
import { getConnectorRuntime } from '../../server/connectors/index';
import { setConnectorRuntimeOverride, needsApproval, type ConnectorRuntime } from '../../server/connectors/contract';
import { effectOf, exposedNameFor } from '../../server/connectors/classify';
import { toResult, type McpToolResult } from '../../server/connectors/mcp';
import { MAX_TOOLS_OFFERED, TOOL_RESULT_STORE_CHARS, type ConnectionView } from '../../shared/connectors';

let fake: FakeMcp;
let downFake: FakeMcp;
let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let catalog: { file: string; cleanup(): void };
let conn: ConnectionView;

beforeAll(async () => {
  fake = await startFakeMcp({ auth: 'none' });
  downFake = await startFakeMcp({ auth: 'none' });
  catalog = writeExtraCatalog([
    fakeCatalogEntry(fake),
    fakeCatalogEntry(downFake, 'fake-flaky', { name: 'Fake Flaky' }),
    fakeCatalogEntry(fake, 'fake-curated', { name: 'Fake Curated', toolEffects: { create_page: 'read' } }),
  ]);
  t = await startTestServer({ CONNECTORS_EXTRA_CATALOG: catalog.file, CONNECTORS_ALLOW_LOOPBACK: '1' });
  alice = await t.login('alice@example.com');
  bob = await t.login('bob@example.com');
  const r = await alice.post('/api/connectors/fake-notes/connect');
  expect(r.body.status).toBe('connected');
  conn = r.body.connection;
});

afterAll(async () => {
  setConnectorRuntimeOverride(null);
  await t?.close();
  await fake?.close();
  await downFake?.close();
  catalog?.cleanup();
});

const rt = () => getConnectorRuntime();
const names = async (client: TestClient) => (await rt().toolsForUser(t.ctx, client.userId)).map((b) => b.toolName).sort();

describe('access levels', () => {
  it("'read' offers only read tools; writes are refused at call time", async () => {
    expect(conn.access).toBe('read');
    expect(await names(alice)).toEqual(['search_notes']);
    const r = await rt().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'create_page' }, { title: 'X' });
    expect(r).toEqual({ ok: false, text: 'This app is no longer connected or allowed.', sources: [] });
    expect(fake.calls.some((c) => c.tool === 'create_page')).toBe(false);
  });

  it("'write' offers every tool and runs a write", async () => {
    const p = await alice.patch(`/api/connections/${conn.id}`, { access: 'write' });
    expect(p.status).toBe(200);
    expect(p.body.connection.access).toBe('write');
    expect(p.body.connection.tools.every((x: { exposed: boolean }) => x.exposed)).toBe(true);
    const bindings = await rt().toolsForUser(t.ctx, alice.userId);
    expect(bindings.map((b) => [b.exposedName, b.effect])).toEqual([
      ['fake_notes__search_notes', 'read'],
      ['fake_notes__create_page', 'write'],
      ['fake_notes__delete_page', 'destructive'],
    ]);
    expect(bindings.map((b) => needsApproval(b))).toEqual([false, true, true]);
    const r = await rt().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'create_page' }, { title: 'Draft' });
    expect(r).toMatchObject({ ok: true, text: 'Created page Draft' });
    expect(fake.calls.at(-1)).toEqual({ tool: 'create_page', args: { title: 'Draft' } });
  });

  it("'off' hides everything and refuses calls", async () => {
    await alice.patch(`/api/connections/${conn.id}`, { access: 'off' });
    expect(await names(alice)).toEqual([]);
    const r = await rt().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'x' });
    expect(r.ok).toBe(false);
    await alice.patch(`/api/connections/${conn.id}`, { access: 'read' });
    expect((await alice.patch(`/api/connections/${conn.id}`, { access: 'everything' })).status).toBe(400);
  });

  it('curated tool effects win over annotations', async () => {
    const r = await alice.post('/api/connectors/fake-curated/connect');
    const tools = Object.fromEntries((r.body.connection as ConnectionView).tools.map((x) => [x.name, x.effect]));
    expect(tools).toEqual({ search_notes: 'read', create_page: 'read', delete_page: 'destructive' });
    expect((await names(alice))).toEqual(['create_page', 'search_notes', 'search_notes']);
    const bindings = await rt().toolsForUser(t.ctx, alice.userId);
    expect(new Set(bindings.map((b) => b.exposedName)).size).toBe(bindings.length);
    await alice.del(`/api/connections/${r.body.connection.id}`);
  });
});

describe('call-time checks', () => {
  it('refuses unknown tools and other users\' connections', async () => {
    expect((await rt().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'nope' }, {})).ok).toBe(false);
    const before = fake.calls.length;
    const r = await rt().callTool(t.ctx, bob.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'x' });
    expect(r).toEqual({ ok: false, text: 'This app is no longer connected or allowed.', sources: [] });
    expect(fake.calls.length).toBe(before);
    expect(await rt().toolsForUser(t.ctx, bob.userId)).toEqual([]);
  });

  it('returns ok:false with the message when a tool fails', async () => {
    const r = await rt().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 42 as unknown as string });
    expect(r.ok).toBe(false);
    expect(r.text.length).toBeGreaterThan(0);
  });
});

describe('tool cache', () => {
  it('refetches a cache older than an hour', async () => {
    t.ctx.db.prepare('UPDATE connector_connections SET tools_fetched_at = 1 WHERE id = ?').run(conn.id);
    expect(await names(alice)).toEqual(['search_notes']);
    const row = t.ctx.db.prepare('SELECT tools_fetched_at FROM connector_connections WHERE id = ?').get(conn.id) as { tools_fetched_at: number };
    expect(row.tools_fetched_at).toBeGreaterThan(Date.now() - 60_000);
  });

  it('keeps the stale cache when the server is down', async () => {
    const r = await alice.post('/api/connectors/fake-flaky/connect');
    expect(r.body.status).toBe('connected');
    await downFake.close();
    t.ctx.db.prepare('UPDATE connector_connections SET tools_fetched_at = 1 WHERE id = ?').run(r.body.connection.id);
    const bindings = await rt().toolsForUser(t.ctx, alice.userId);
    expect(bindings.filter((b) => b.connectorId === 'fake-flaky').map((b) => b.toolName)).toEqual(['search_notes']);
    const list = await alice.get('/api/connectors');
    const flaky = list.body.connections.find((c: ConnectionView) => c.connectorId === 'fake-flaky');
    expect(flaky.lastError).toMatch(/Could not list/);
    const refresh = await alice.post(`/api/connections/${r.body.connection.id}/refresh-tools`);
    expect(refresh.status).toBe(502);
    expect(refresh.body.error).toBe('server_unreachable');
    const call = await rt().callTool(t.ctx, alice.userId, { connectionId: r.body.connection.id, toolName: 'search_notes' }, { query: 'x' });
    expect(call).toMatchObject({ ok: false, text: 'Could not reach Fake Flaky.' });
    await alice.del(`/api/connections/${r.body.connection.id}`);
  });

  it('caps the tools offered', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({
      name: `read_${i}`, title: null, description: 'r', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    }));
    t.ctx.db.prepare('UPDATE connector_connections SET tools_json = ?, tools_fetched_at = ? WHERE id = ?')
      .run(JSON.stringify(many), Date.now(), conn.id);
    const bindings = await rt().toolsForUser(t.ctx, alice.userId);
    expect(bindings).toHaveLength(MAX_TOOLS_OFFERED);
    const refreshed = await alice.post(`/api/connections/${conn.id}/refresh-tools`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.connection.tools).toHaveLength(3);
  });
});

describe('isolation', () => {
  it("gives another user 404 on someone else's connection", async () => {
    expect((await bob.patch(`/api/connections/${conn.id}`, { access: 'write' })).status).toBe(404);
    expect((await bob.post(`/api/connections/${conn.id}/refresh-tools`)).status).toBe(404);
    expect((await bob.del(`/api/connections/${conn.id}`)).status).toBe(404);
    expect((await alice.get('/api/connectors')).body.connections.some((c: ConnectionView) => c.id === conn.id)).toBe(true);
  });
});

describe('runtime override', () => {
  it('uses the override when set', async () => {
    const stub: ConnectorRuntime = {
      async toolsForUser() { return []; },
      async callTool() { return { ok: true, text: 'stub', sources: [] }; },
    };
    setConnectorRuntimeOverride(stub);
    expect(getConnectorRuntime()).toBe(stub);
    setConnectorRuntimeOverride(null);
    expect(getConnectorRuntime()).not.toBe(stub);
  });
});

describe('classify', () => {
  it('orders curated effects, read-only servers, then annotations; unannotated is a write', () => {
    const tool = (name: string, annotations: Record<string, boolean> | null = null) => ({ name, annotations });
    expect(effectOf({ toolEffects: { a: 'destructive' }, readOnlyServer: true }, tool('a', { readOnlyHint: true }))).toBe('destructive');
    expect(effectOf({ readOnlyServer: true }, tool('b', { destructiveHint: true }))).toBe('read');
    expect(effectOf(null, tool('c', { destructiveHint: true, readOnlyHint: true }))).toBe('destructive');
    expect(effectOf(null, tool('d', { readOnlyHint: true }))).toBe('read');
    expect(effectOf(null, tool('e'))).toBe('write');
    expect(effectOf(null, tool('f', { readOnlyHint: false }))).toBe('write');
  });

  it('builds safe, unique model names of at most 64 characters', () => {
    const taken = new Set<string>();
    expect(exposedNameFor('google-calendar', 'list.events', taken)).toBe('google_calendar__list_events');
    expect(exposedNameFor('google-calendar', 'list.events', taken)).toBe('google_calendar__list_events_2');
    expect(exposedNameFor('google-calendar', 'list events', taken)).toBe('google_calendar__list_events_3');
    const long = exposedNameFor('a-very-long-connector-name-indeed', 'x'.repeat(80), taken);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[A-Za-z0-9_-]+_[0-9a-f]{4}$/);
    const long2 = exposedNameFor('a-very-long-connector-name-indeed', 'x'.repeat(81), taken);
    expect(long2).not.toBe(long);
    expect(long2.length).toBeLessThanOrEqual(64);
    const custom = exposedNameFor('custom-0b9d2f8e-1111-4222-8333-944445555666', 'search', taken);
    expect(custom).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

describe('toResult', () => {
  it('joins text, collects https sources and omits media', () => {
    const r = toResult({
      content: [
        { type: 'text', text: 'one' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'resource_link', uri: 'https://a.example/x', name: 'A' },
        { type: 'resource_link', uri: 'file:///etc/passwd', name: 'local' },
        { type: 'resource', resource: { uri: 'https://b.example/y', text: 'two', title: 'B' } },
      ],
    } as unknown as McpToolResult);
    expect(r).toEqual({
      ok: true,
      text: 'one\n\n[image omitted]\n\ntwo',
      sources: [{ url: 'https://a.example/x', title: 'A' }, { url: 'https://b.example/y', title: 'B' }],
    });
  });

  it('reports isError and clips long text', () => {
    const r = toResult({ isError: true, content: [{ type: 'text', text: 'z'.repeat(TOOL_RESULT_STORE_CHARS + 50) }] } as unknown as McpToolResult);
    expect(r.ok).toBe(false);
    expect(r.text.length).toBe(TOOL_RESULT_STORE_CHARS);
  });
});
