import { describe, it, expect, afterAll } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';
import { startFakeMcp, fakeCatalogEntry, writeExtraCatalog, type FakeMcp } from '../helpers/fakeMcp';
import {
  builtinCatalog, CatalogEntrySchema, catalogView, loadCatalog, CATALOG_ID_RE,
} from '../../server/connectors/catalog';
import type { ConnectorsResponse } from '../../shared/connectors';

const servers: TestServer[] = [];
const fakes: FakeMcp[] = [];
const cleanups: (() => void)[] = [];
afterAll(async () => {
  for (const s of servers) await s.close();
  for (const f of fakes) await f.close();
  for (const c of cleanups) c();
});

describe('reviewed catalog', () => {
  const all = builtinCatalog();

  it('has the 28 reviewed entries with unique ids', () => {
    expect(all).toHaveLength(28);
    const ids = all.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(CATALOG_ID_RE);
  });

  it('every entry passes the schema and uses https', () => {
    for (const e of all) {
      const r = CatalogEntrySchema.safeParse(e);
      expect(r.success, `${e.id}: ${r.success ? '' : r.error.issues[0]?.message}`).toBe(true);
      expect(new URL(e.url).protocol, e.id).toBe('https:');
      if (e.docsUrl) expect(new URL(e.docsUrl).protocol, e.id).toBe('https:');
      if (e.pasteToken?.whoami) expect(new URL(e.pasteToken.whoami.url).protocol, e.id).toBe('https:');
      if (e.pasteToken?.helpUrl) expect(new URL(e.pasteToken.helpUrl).protocol, e.id).toBe('https:');
      expect(e.defaultAccess, e.id).toBe('read');
      // One sentence about what a writer gets.
      expect(e.description, e.id).toMatch(/^[A-Z].*\.$/);
      expect(e.description.split(/\.\s/).length, e.id).toBe(1);
    }
  });

  it('marks the right auth styles', () => {
    const by = Object.fromEntries(all.map((e) => [e.id, e]));
    expect(by.exa.auth).toBe('none');
    expect(by.github.auth).toBe('token');
    expect(by.slack.auth).toBe('token');
    expect(by.slack.pasteToken?.whoami).toBeUndefined();
    expect(by.linear.pasteToken?.whoami?.tokenScheme).toBe('');
    for (const id of ['asana', 'gmail', 'google-calendar']) {
      expect(by[id].oauth?.registration, id).toBe('manual');
    }
    expect(by.gmail.oauth?.authorizationParams).toEqual({ access_type: 'offline', prompt: 'consent' });
    expect(by.gmail.oauth?.scopes?.every((s) => s.startsWith('https://www.googleapis.com/auth/gmail.'))).toBe(true);
    expect(by['google-calendar'].oauth?.scopes).toContain('https://www.googleapis.com/auth/calendar.events');
    // Manual entries never use dynamic registration; dynamic ones never need a client.
    for (const e of all) {
      const v = catalogView(e, false);
      if (e.auth !== 'oauth') expect(v.clientRegistration, e.id).toBeNull();
      else expect(v.clientRegistration, e.id).toBe(e.oauth!.registration);
      expect(v.monogram, e.id).toMatch(/^.{1,2}$/u);
      expect(v.reviewed).toBe(true);
    }
  });

  it('does not use extra entries without a file', () => {
    expect(loadCatalog({ connectors: { allowLoopback: false, extraCatalogPath: null } })).toHaveLength(28);
  });
});

describe('extra catalog entries', () => {
  it('validates entries and skips bad ones', async () => {
    const fake = await startFakeMcp({ auth: 'none' });
    fakes.push(fake);
    const good = fakeCatalogEntry(fake, 'fake-ok');
    const cat = writeExtraCatalog([
      good,
      fakeCatalogEntry(fake, 'Bad_ID'),
      fakeCatalogEntry(fake, 'exa'), // clashes with a built-in id
      { ...fakeCatalogEntry(fake, 'fake-insecure'), url: 'http://example.com/mcp' },
      { ...fakeCatalogEntry(fake, 'fake-token-missing'), auth: 'token' },
    ]);
    cleanups.push(cat.cleanup);
    const withFlag = loadCatalog({ connectors: { allowLoopback: true, extraCatalogPath: cat.file } });
    expect(withFlag.map((e) => e.id).slice(28)).toEqual(['fake-ok']);
    // Without the loopback flag even the good loopback entry is refused.
    const noFlag = loadCatalog({ connectors: { allowLoopback: false, extraCatalogPath: cat.file } });
    expect(noFlag).toHaveLength(28);
  });
});

describe('GET /api/connectors', () => {
  it('lists the catalog plus extra entries, without secrets', async () => {
    const fake = await startFakeMcp({ auth: 'none' });
    fakes.push(fake);
    const cat = writeExtraCatalog([fakeCatalogEntry(fake)]);
    cleanups.push(cat.cleanup);
    const t = await startTestServer({ CONNECTORS_EXTRA_CATALOG: cat.file, CONNECTORS_ALLOW_LOOPBACK: '1' });
    servers.push(t);
    const owner = await t.login('owner@example.com');
    const member = await t.login('member@example.com');

    const r = await owner.get<ConnectorsResponse>('/api/connectors');
    expect(r.status).toBe(200);
    expect(r.body.catalog).toHaveLength(29);
    expect(r.body.catalog.at(-1)).toMatchObject({ id: 'fake-notes', reviewed: true, auth: 'none', pasteToken: null });
    expect(r.body.custom).toEqual([]);
    expect(r.body.connections).toEqual([]);
    expect(r.body.redirectUri).toBe(`${t.config.publicUrl}/api/connectors/oauth/callback`);
    expect(r.body.oauthAvailable).toBe(true);
    expect(r.body.isOwner).toBe(true);
    const linear = r.body.catalog.find((e) => e.id === 'linear')!;
    expect(linear.pasteToken).toEqual({
      label: 'Linear API key', hint: expect.any(String), helpUrl: 'https://linear.app/docs/mcp',
    });
    // whoami internals are server-only.
    expect(JSON.stringify(r.body)).not.toMatch(/whoami|labelPaths|api\.linear\.app\/graphql/);

    expect((await member.get<ConnectorsResponse>('/api/connectors')).body.isOwner).toBe(false);
    expect((await t.anon.get('/api/connectors')).status).toBe(401);

    // A no-auth server connects straight away.
    const c = await member.post('/api/connectors/fake-notes/connect');
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('connected');
    expect(c.body.connection).toMatchObject({ connectorId: 'fake-notes', authKind: 'none', status: 'connected', access: 'read' });
    expect(c.body.connection.tools).toHaveLength(3);

    const unknown = await member.post('/api/connectors/no-such-app/connect');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('unknown_connector');
    const weird = await member.post('/api/connectors/..%2F..%2Fetc/connect');
    expect(weird.status).toBe(404);

    // A token-only entry can't start an OAuth connect.
    const gh = await member.post('/api/connectors/github/connect');
    expect(gh.status).toBe(400);
  });

  it('says OAuth needs https on a plain-http public address', async () => {
    const t = await startTestServer({ PUBLIC_URL: 'http://notes.example.com' });
    servers.push(t);
    const u = await t.login('owner@example.com');
    const r = await u.get<ConnectorsResponse>('/api/connectors');
    expect(r.body.oauthAvailable).toBe(false);
    const c = await u.post('/api/connectors/tavily/connect');
    expect(c.status).toBe(400);
    expect(c.body.error).toBe('https_required');
  });
});
