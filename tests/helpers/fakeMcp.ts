// OWNER: Slice B (connectors server). A fake MCP server with its own OAuth authorization
// server, for connector tests (Slice B, Slice C) and e2e.
//
//   const fake = await startFakeMcp({ auth: 'oauth' });
//   writeFileSync(file, JSON.stringify([fakeCatalogEntry(fake)]));
//   const t = await startTestServer({ CONNECTORS_EXTRA_CATALOG: file, CONNECTORS_ALLOW_LOOPBACK: '1' });
//
// OAuth: RFC 9728 protected-resource metadata, RFC 8414 server metadata, dynamic client
// registration (RFC 7591), an /authorize that auto-approves (302 back with code and state),
// and /token for authorization_code (PKCE S256 checked) and refresh_token (rotated).
// MCP: stateless streamable HTTP at /mcp with three tools:
//   search_notes {query}  readOnlyHint      -> text + resource_link https://fake.example/notes/1
//   create_page {title}   no annotations    -> "Created page <title>"
//   delete_page {id}      destructiveHint   -> "Deleted page <id>"
import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export type FakeAuth = 'oauth' | 'token' | 'none';

export interface FakeClient { client_id: string; client_secret?: string; redirect_uris: string[] }

export interface FakeMcp {
  url: string;          // http://127.0.0.1:<port>/mcp
  origin: string;
  auth: FakeAuth;
  calls: { tool: string; args: unknown }[];
  registrations: number;
  tokensIssued: number;
  refreshes: number;
  /** For auth 'token' (and the /whoami endpoint). */
  validToken: string;
  /** Requests that reached /authorize (valid or not). */
  authorizeHits: number;
  /** When true, /token answers 503 (an outage at the vendor's sign-in server). */
  tokenEndpointDown: boolean;
  /** Invalidate every access token issued so far (refresh tokens keep working). */
  expireAccessTokens(): void;
  /** Invalidate every refresh token too (the next refresh fails with invalid_grant). */
  revokeRefreshTokens(): void;
  /** Pre-register a client (for manually registered OAuth clients). */
  addClient(c: FakeClient): void;
  close(): Promise<void>;
}

export interface FakeMcpOptions { auth?: FakeAuth; accessTtlSec?: number }

const b64url = (b: Buffer) => b.toString('base64url');
const token = (prefix: string) => `${prefix}_${b64url(randomBytes(18))}`;

export async function startFakeMcp(opts: FakeMcpOptions = {}): Promise<FakeMcp> {
  const auth: FakeAuth = opts.auth ?? 'oauth';
  const accessTtlSec = opts.accessTtlSec ?? 3600;
  const clients = new Map<string, FakeClient>();
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; expires: number }>();
  const access = new Map<string, number>(); // token -> expires at (ms)
  const refresh = new Map<string, string>(); // token -> client id

  const app = express();
  app.disable('x-powered-by');

  const fake: FakeMcp = {
    url: '',
    origin: '',
    auth,
    calls: [],
    registrations: 0,
    tokensIssued: 0,
    refreshes: 0,
    validToken: token('fake_pat'),
    authorizeHits: 0,
    tokenEndpointDown: false,
    expireAccessTokens() { access.clear(); },
    revokeRefreshTokens() { refresh.clear(); },
    addClient(c) { clients.set(c.client_id, { ...c }); },
    close: async () => {},
  };

  const issue = (clientId: string) => {
    const at = token('fake_at');
    const rt = token('fake_rt');
    access.set(at, Date.now() + accessTtlSec * 1000);
    refresh.set(rt, clientId);
    fake.tokensIssued++;
    return { access_token: at, token_type: 'Bearer', expires_in: accessTtlSec, refresh_token: rt, scope: 'notes' };
  };

  const prm = () => ({
    resource: fake.url,
    authorization_servers: [fake.origin],
    scopes_supported: ['notes'],
    bearer_methods_supported: ['header'],
  });

  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => {
    if (auth !== 'oauth') { res.status(404).json({ error: 'not_found' }); return; }
    res.json(prm());
  });

  app.get('/.well-known/oauth-authorization-server', (_req, res) => {
    if (auth !== 'oauth') { res.status(404).json({ error: 'not_found' }); return; }
    res.json({
      issuer: fake.origin,
      authorization_endpoint: `${fake.origin}/authorize`,
      token_endpoint: `${fake.origin}/token`,
      registration_endpoint: `${fake.origin}/register`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: ['notes'],
    });
  });

  app.post('/register', express.json(), (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (!uris.length) { res.status(400).json({ error: 'invalid_redirect_uri' }); return; }
    const clientId = token('fake_client');
    clients.set(clientId, { client_id: clientId, redirect_uris: uris });
    fake.registrations++;
    res.status(201).json({ ...body, client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), token_endpoint_auth_method: 'none' });
  });

  app.get('/authorize', (req, res) => {
    fake.authorizeHits++;
    const q = req.query as Record<string, string | undefined>;
    const client = q.client_id ? clients.get(q.client_id) : undefined;
    if (!client) { res.status(400).json({ error: 'invalid_client' }); return; }
    if (!q.redirect_uri || !client.redirect_uris.includes(q.redirect_uri)) { res.status(400).json({ error: 'invalid_redirect_uri' }); return; }
    if (q.response_type !== 'code') { res.status(400).json({ error: 'unsupported_response_type' }); return; }
    if (q.code_challenge_method !== 'S256' || !q.code_challenge) { res.status(400).json({ error: 'invalid_request', error_description: 'PKCE S256 required' }); return; }
    if (!q.state) { res.status(400).json({ error: 'invalid_request', error_description: 'state required' }); return; }
    const code = token('fake_code');
    codes.set(code, { clientId: client.client_id, redirectUri: q.redirect_uri, challenge: q.code_challenge, expires: Date.now() + 60_000 });
    const back = new URL(q.redirect_uri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.state);
    res.redirect(302, back.href);
  });

  app.post('/token', express.urlencoded({ extended: false }), (req, res) => {
    if (fake.tokenEndpointDown) { res.status(503).json({ error: 'temporarily_unavailable' }); return; }
    const b = (req.body ?? {}) as Record<string, string | undefined>;
    const client = b.client_id ? clients.get(b.client_id) : undefined;
    if (!client) { res.status(401).json({ error: 'invalid_client' }); return; }
    if (client.client_secret && b.client_secret !== client.client_secret) { res.status(401).json({ error: 'invalid_client' }); return; }
    if (b.grant_type === 'authorization_code') {
      const c = b.code ? codes.get(b.code) : undefined;
      if (b.code) codes.delete(b.code);
      if (!c || c.expires < Date.now() || c.clientId !== client.client_id || c.redirectUri !== b.redirect_uri) {
        res.status(400).json({ error: 'invalid_grant' }); return;
      }
      const challenge = b64url(createHash('sha256').update(b.code_verifier ?? '').digest());
      if (challenge !== c.challenge) { res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE mismatch' }); return; }
      res.json(issue(client.client_id));
      return;
    }
    if (b.grant_type === 'refresh_token') {
      const owner = b.refresh_token ? refresh.get(b.refresh_token) : undefined;
      if (!owner || owner !== client.client_id) { res.status(400).json({ error: 'invalid_grant' }); return; }
      refresh.delete(b.refresh_token!);
      fake.refreshes++;
      res.json(issue(client.client_id));
      return;
    }
    res.status(400).json({ error: 'unsupported_grant_type' });
  });

  const bearer = (h: string | undefined) => (h && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '');

  app.get('/whoami', (req, res) => {
    if (bearer(req.headers.authorization) !== fake.validToken) { res.status(401).json({ error: 'unauthorized' }); return; }
    res.json({ user: { name: 'Fake Writer', email: 'writer@fake.example' } });
  });

  const authorized = (req: express.Request): boolean => {
    if (auth === 'none') return true;
    const t = bearer(req.headers.authorization);
    if (auth === 'token') return t === fake.validToken;
    const exp = access.get(t);
    return exp !== undefined && exp > Date.now();
  };

  const buildServer = () => {
    const server = new McpServer({ name: 'fake-notes', version: '1.0.0' });
    server.registerTool('search_notes', {
      title: 'Search notes',
      description: 'Search the fake notes for a phrase.',
      inputSchema: { query: z.string() },
      annotations: { readOnlyHint: true },
    }, async ({ query }) => {
      fake.calls.push({ tool: 'search_notes', args: { query } });
      return {
        content: [
          { type: 'text', text: `Found: Field notes about ${query}` },
          { type: 'resource_link', uri: 'https://fake.example/notes/1', name: 'Field notes', mimeType: 'text/html' },
        ],
      };
    });
    server.registerTool('create_page', {
      description: 'Create a page with a title.',
      inputSchema: { title: z.string() },
    }, async ({ title }) => {
      fake.calls.push({ tool: 'create_page', args: { title } });
      return { content: [{ type: 'text', text: `Created page ${title}` }] };
    });
    server.registerTool('delete_page', {
      description: 'Delete a page by id.',
      inputSchema: { id: z.string() },
      annotations: { destructiveHint: true },
    }, async ({ id }) => {
      fake.calls.push({ tool: 'delete_page', args: { id } });
      return { content: [{ type: 'text', text: `Deleted page ${id}` }] };
    });
    return server;
  };

  app.post('/mcp', express.json(), async (req, res) => {
    if (!authorized(req)) {
      if (auth === 'oauth') {
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${fake.origin}/.well-known/oauth-protected-resource/mcp"`);
      }
      res.status(401).json({ error: 'invalid_token' });
      return;
    }
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: String(e) }, id: null });
    }
  });
  app.all('/mcp', (_req, res) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  fake.origin = `http://127.0.0.1:${port}`;
  fake.url = `${fake.origin}/mcp`;
  let closing: Promise<void> | undefined;
  fake.close = () => {
    closing ??= new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };
  return fake;
}

/**
 * A CatalogEntry (JSON for CONNECTORS_EXTRA_CATALOG) pointing at the fake. Override any field,
 * e.g. `{ oauth: { registration: 'manual' } }` or `{ defaultAccess: 'write' }`.
 */
export function fakeCatalogEntry(fake: FakeMcp, id = 'fake-notes', overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id,
    name: 'Fake Notes',
    description: 'A test notes app that runs on this machine.',
    category: 'docs',
    url: fake.url,
    docsUrl: null,
    auth: fake.auth,
    defaultAccess: 'read',
  };
  if (fake.auth === 'oauth') base.oauth = { registration: 'dynamic' };
  if (fake.auth === 'token') {
    base.pasteToken = {
      label: 'Fake Notes token',
      hint: 'Any token the fake server issued.',
      whoami: { method: 'GET', url: `${fake.origin}/whoami`, labelPaths: ['user.name', 'user.email'] },
    };
  }
  return { ...base, ...overrides };
}

/** Writes entries to a temp CONNECTORS_EXTRA_CATALOG file; returns its path and a cleanup. */
export function writeExtraCatalog(entries: unknown[]): { file: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'nb-catalog-'));
  const file = join(dir, 'extra-catalog.json');
  writeFileSync(file, JSON.stringify(entries));
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Minimal client shape (tests/helpers/server.ts TestClient fits). */
interface CookieClient {
  post(path: string, body?: unknown): Promise<{ status: number; body: any }>;
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

/**
 * Runs the whole OAuth connect with no browser: POST connect, follow the fake's auto-approving
 * /authorize, then GET our callback with the client's cookie. Returns the callback response
 * (a 302 to /settings/apps?connected=<id> on success).
 */
export async function connectViaOAuth(client: CookieClient, connectorId: string): Promise<Response> {
  const start = await client.post(`/api/connectors/${connectorId}/connect`, {});
  if (start.status !== 200 || start.body?.status !== 'authorize') {
    throw new Error(`connect did not ask to authorize: ${start.status} ${JSON.stringify(start.body)}`);
  }
  const vendor = await fetch(start.body.authorizationUrl as string, { redirect: 'manual' });
  const loc = vendor.headers.get('location');
  if (vendor.status !== 302 || !loc) throw new Error(`authorize did not redirect: ${vendor.status} ${await vendor.text()}`);
  const back = new URL(loc);
  return client.fetch(back.pathname + back.search);
}
