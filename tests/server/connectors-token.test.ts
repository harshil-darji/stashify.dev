import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { startFakeMcp, fakeCatalogEntry, writeExtraCatalog, type FakeMcp } from '../helpers/fakeMcp';
import { getConnectorRuntime } from '../../server/connectors/index';
import { labelFrom } from '../../server/connectors/tokens';
import type { ConnectorsResponse } from '../../shared/connectors';

let fake: FakeMcp;
let t: TestServer;
let alice: TestClient;
let bob: TestClient;
let catalog: { file: string; cleanup(): void };
let graphql: Server;
let graphqlUrl: string;

beforeAll(async () => {
  fake = await startFakeMcp({ auth: 'token' });
  // A GraphQL-style whoami that takes the raw key (no "Bearer") and answers 200 + errors for a bad one.
  graphql = createServer((req, res) => {
    const ok = req.headers.authorization === fake.validToken;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(ok
      ? { data: { viewer: { id: 'u1', displayName: '', email: 'gql@fake.example' } } }
      : { errors: [{ message: 'Authentication required' }] }));
  });
  await new Promise<void>((r) => graphql.listen(0, '127.0.0.1', () => r()));
  graphqlUrl = `http://127.0.0.1:${(graphql.address() as AddressInfo).port}/graphql`;

  catalog = writeExtraCatalog([
    fakeCatalogEntry(fake), // whoami at /whoami, label user.name
    fakeCatalogEntry(fake, 'fake-nowho', {
      name: 'Fake No Whoami',
      pasteToken: { label: 'Token', hint: 'Checked with tools/list only.' },
    }),
    fakeCatalogEntry(fake, 'fake-gql', {
      name: 'Fake GraphQL',
      pasteToken: {
        label: 'Key', hint: 'Raw key.',
        whoami: {
          method: 'POST', url: graphqlUrl, headers: { 'content-type': 'application/json' },
          body: '{"query":"{ viewer { id } }"}', tokenScheme: '',
          labelPaths: ['data.viewer.displayName', 'data.viewer.email'],
        },
      },
    }),
    { ...fakeCatalogEntry(fake, 'fake-down', { name: 'Fake Down', pasteToken: { label: 'T', hint: 'h' } }), url: 'http://127.0.0.1:1/mcp' },
  ]);
  t = await startTestServer({ CONNECTORS_EXTRA_CATALOG: catalog.file, CONNECTORS_ALLOW_LOOPBACK: '1' });
  alice = await t.login('alice@example.com');
  bob = await t.login('bob@example.com');
});

afterAll(async () => {
  await t?.close();
  await fake?.close();
  await new Promise<void>((r) => (graphql ? graphql.close(() => r()) : r()));
  catalog?.cleanup();
});

describe('pasted tokens', () => {
  it('connects with a good token and reads the account label from whoami', async () => {
    const r = await alice.post('/api/connectors/fake-notes/token', { token: `  ${fake.validToken}  ` });
    expect(r.status).toBe(200);
    expect(r.body.connection).toMatchObject({
      connectorId: 'fake-notes', status: 'connected', authKind: 'token', accountLabel: 'Fake Writer', access: 'read',
    });
    expect(r.body.connection.tools.map((x: { name: string }) => x.name).sort()).toEqual(['create_page', 'delete_page', 'search_notes']);
    const row = t.ctx.db.prepare('SELECT credentials_sealed FROM connector_connections WHERE id = ?').get(r.body.connection.id) as { credentials_sealed: string };
    expect(row.credentials_sealed).toMatch(/^v1\./);
    expect(row.credentials_sealed).not.toContain(fake.validToken);
    const list = await alice.get<ConnectorsResponse>('/api/connectors');
    expect(JSON.stringify(list.body)).not.toContain(fake.validToken);

    const res = await getConnectorRuntime().callTool(t.ctx, alice.userId, { connectionId: r.body.connection.id, toolName: 'search_notes' }, { query: 'ink' });
    expect(res).toMatchObject({ ok: true, text: 'Found: Field notes about ink' });
  });

  it('rejects a bad token with token_rejected (whoami says 401)', async () => {
    const r = await bob.post('/api/connectors/fake-notes/token', { token: 'wrong-token' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('token_rejected');
    const list = await bob.get<ConnectorsResponse>('/api/connectors');
    expect(list.body.connections).toEqual([]);
  });

  it('checks a token with tools/list when there is no whoami', async () => {
    const bad = await bob.post('/api/connectors/fake-nowho/token', { token: 'wrong-token' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('token_rejected');
    const good = await bob.post('/api/connectors/fake-nowho/token', { token: fake.validToken });
    expect(good.status).toBe(200);
    expect(good.body.connection).toMatchObject({ status: 'connected', accountLabel: null });
  });

  it('sends a raw key to a GraphQL whoami and treats an errors-only reply as a rejection', async () => {
    const bad = await bob.post('/api/connectors/fake-gql/token', { token: 'nope' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('token_rejected');
    const good = await bob.post('/api/connectors/fake-gql/token', { token: fake.validToken });
    expect(good.status).toBe(200);
    expect(good.body.connection.accountLabel).toBe('gql@fake.example'); // empty displayName skipped
  });

  it('says server_unreachable when the server is down', async () => {
    const r = await bob.post('/api/connectors/fake-down/token', { token: 'anything' });
    expect(r.status).toBe(502);
    expect(r.body.error).toBe('server_unreachable');
  });

  it('validates the request', async () => {
    expect((await bob.post('/api/connectors/fake-notes/token', { token: '' })).status).toBe(400);
    expect((await bob.post('/api/connectors/fake-notes/token', { token: 'x'.repeat(4097) })).status).toBe(400);
    const noPaste = await bob.post('/api/connectors/exa/token', { token: 'abc' });
    expect(noPaste.status).toBe(400);
    expect((await bob.post('/api/connectors/nope-nope/token', { token: 'abc' })).status).toBe(404);
  });

  it('marks the connection needs_auth when the server stops accepting the token', async () => {
    const conn = (await alice.get<ConnectorsResponse>('/api/connectors')).body.connections.find((c) => c.connectorId === 'fake-notes')!;
    const saved = fake.validToken;
    fake.validToken = 'rotated-by-vendor';
    try {
      const res = await getConnectorRuntime().callTool(t.ctx, alice.userId, { connectionId: conn.id, toolName: 'search_notes' }, { query: 'x' });
      expect(res.ok).toBe(false);
      expect(res.text).toMatch(/sign in again/);
      const after = (await alice.get<ConnectorsResponse>('/api/connectors')).body.connections.find((c) => c.id === conn.id)!;
      expect(after.status).toBe('needs_auth');
    } finally {
      fake.validToken = saved;
    }
    // Pasting the token again brings it back.
    const again = await alice.post('/api/connectors/fake-notes/token', { token: saved });
    expect(again.body.connection.status).toBe('connected');
    expect(again.body.connection.id).toBe(conn.id);
  });
});

describe('labelFrom', () => {
  it('takes the first non-empty value along dotted paths', () => {
    expect(labelFrom({ a: { b: '' }, c: 'x' }, ['a.b', 'c'])).toBe('x');
    expect(labelFrom({ id: 42 }, ['login', 'id'])).toBe('42');
    expect(labelFrom(null, ['a'])).toBeNull();
    expect(labelFrom({ a: 'y'.repeat(500) }, ['a'])).toHaveLength(120);
  });
});
