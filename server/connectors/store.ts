// OWNER: Slice B (connectors server). Rows, views and sealed credentials for connectors.
//
// Secrets never leave this module unsealed except to the OAuth/token/MCP code that needs
// them; views (toView, customView, catalog views) never include credentials.
// Sealing AAD: connection:<id> for credentials, client:<connectorId> for manual clients.
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Ctx } from '../lib/http';
import { notFound } from '../lib/http';
import { newId } from '../lib/ids';
import { parseJson } from '../db/index';
import { sealJson, unsealJson, seal, unseal } from '../lib/sealed';
import {
  inkFor, monogramFor,
  type ConnectionAccess, type ConnectionStatus, type ConnectionView, type ConnectorAuth,
  type ConnectorToolView, type CustomServerView,
} from '../../shared/connectors';
import { findCatalogEntry, type CatalogEntry } from './catalog';
import { effectOf, type CachedTool } from './classify';

export interface ConnectionRow {
  id: string;
  user_id: string;
  connector_id: string;
  status: ConnectionStatus;
  auth_kind: ConnectorAuth;
  account_label: string | null;
  credentials_sealed: string | null;
  access: ConnectionAccess;
  tools_json: string;
  tools_fetched_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface CustomServerRow {
  id: string;
  user_id: string;
  name: string;
  url: string;
  created_at: number;
}

/** What a connector id points at: a reviewed catalog entry or an owner-added server. */
export interface Target {
  id: string;
  name: string;
  url: string;
  reviewed: boolean;
  entry: CatalogEntry | null;
  custom: CustomServerRow | null;
}

export type StoredTokens = OAuthTokens & { obtainedAt: number };

export interface OAuthCredentials {
  kind: 'oauth';
  clientInformation: OAuthClientInformationMixed | null;
  tokens: StoredTokens;
  discoveryState?: OAuthDiscoveryState;
  scope?: string;
}
export interface TokenCredentials { kind: 'token'; token: string }
export type Credentials = OAuthCredentials | TokenCredentials;

export const CUSTOM_ID_RE = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------- targets ----------

export function getCustomServer(ctx: Ctx, id: string): CustomServerRow | null {
  if (!CUSTOM_ID_RE.test(id)) return null;
  return (ctx.db.prepare('SELECT * FROM connector_servers WHERE id = ?').get(id) as CustomServerRow | undefined) ?? null;
}

export function resolveTarget(ctx: Ctx, connectorId: string): Target | null {
  if (CUSTOM_ID_RE.test(connectorId)) {
    const c = getCustomServer(ctx, connectorId);
    return c ? { id: c.id, name: c.name, url: c.url, reviewed: false, entry: null, custom: c } : null;
  }
  const e = findCatalogEntry(ctx.config, connectorId);
  return e ? { id: e.id, name: e.name, url: e.url, reviewed: true, entry: e, custom: null } : null;
}

// ---------- connections ----------

export function getConnection(ctx: Ctx, userId: string, id: string): ConnectionRow | null {
  if (typeof id !== 'string' || id.length > 64) return null;
  return (ctx.db.prepare('SELECT * FROM connector_connections WHERE id = ? AND user_id = ?').get(id, userId) as ConnectionRow | undefined) ?? null;
}

/** Scoped lookup that throws 404 when the connection is not the user's. */
export function requireConnection(ctx: Ctx, userId: string, id: string): ConnectionRow {
  const row = getConnection(ctx, userId, id);
  if (!row) throw notFound('No such connection.');
  return row;
}

export function getConnectionFor(ctx: Ctx, userId: string, connectorId: string): ConnectionRow | null {
  return (ctx.db.prepare('SELECT * FROM connector_connections WHERE user_id = ? AND connector_id = ?').get(userId, connectorId) as ConnectionRow | undefined) ?? null;
}

export function listConnectionRows(ctx: Ctx, userId: string): ConnectionRow[] {
  return ctx.db.prepare('SELECT * FROM connector_connections WHERE user_id = ? ORDER BY created_at, id').all(userId) as unknown as ConnectionRow[];
}

/** The user's connection to `target`, created when missing (status kept when it exists). */
export function upsertConnection(ctx: Ctx, userId: string, target: Target, authKind: ConnectorAuth): ConnectionRow {
  const existing = getConnectionFor(ctx, userId, target.id);
  const now = ctx.now();
  if (existing) {
    if (existing.auth_kind !== authKind) {
      ctx.db.prepare('UPDATE connector_connections SET auth_kind = ?, updated_at = ? WHERE id = ?').run(authKind, now, existing.id);
      return { ...existing, auth_kind: authKind, updated_at: now };
    }
    return existing;
  }
  const id = newId();
  const access = target.entry?.defaultAccess ?? 'read';
  ctx.db.prepare(
    `INSERT INTO connector_connections (id, user_id, connector_id, status, auth_kind, access, created_at, updated_at)
     VALUES (?, ?, ?, 'needs_auth', ?, ?, ?, ?)`,
  ).run(id, userId, target.id, authKind, access, now, now);
  return getConnection(ctx, userId, id)!;
}

export interface ConnectionPatch {
  status?: ConnectionStatus;
  auth_kind?: ConnectorAuth;
  account_label?: string | null;
  access?: ConnectionAccess;
  last_error?: string | null;
}

export function updateConnection(ctx: Ctx, id: string, patch: ConnectionPatch): void {
  const keys = Object.keys(patch) as (keyof ConnectionPatch)[];
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  const vals = keys.map((k) => patch[k] ?? null);
  ctx.db.prepare(`UPDATE connector_connections SET ${sets}, updated_at = ? WHERE id = ?`).run(...vals, ctx.now(), id);
}

export function deleteConnection(ctx: Ctx, userId: string, id: string): boolean {
  const r = ctx.db.prepare('DELETE FROM connector_connections WHERE id = ? AND user_id = ?').run(id, userId);
  return Number(r.changes) > 0;
}

export function saveCredentials(ctx: Ctx, id: string, creds: Credentials | null): void {
  const sealed = creds ? sealJson(ctx.config, creds, `connection:${id}`) : null;
  ctx.db.prepare('UPDATE connector_connections SET credentials_sealed = ?, updated_at = ? WHERE id = ?').run(sealed, ctx.now(), id);
}

/** The connection's credentials, or null when there are none or they can't be opened (fail closed). */
export function loadCredentials(ctx: Ctx, row: Pick<ConnectionRow, 'id' | 'credentials_sealed'>): Credentials | null {
  if (!row.credentials_sealed) return null;
  try {
    return unsealJson<Credentials>(ctx.config, row.credentials_sealed, `connection:${row.id}`);
  } catch {
    return null;
  }
}

export function cachedTools(row: Pick<ConnectionRow, 'tools_json'>): CachedTool[] {
  const list = parseJson<unknown>(row.tools_json, []);
  return Array.isArray(list) ? (list as CachedTool[]) : [];
}

export function saveTools(ctx: Ctx, id: string, tools: CachedTool[]): void {
  const now = ctx.now();
  ctx.db.prepare('UPDATE connector_connections SET tools_json = ?, tools_fetched_at = ?, last_error = NULL, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(tools), now, now, id);
}

export function toolAllowed(access: ConnectionAccess, effect: 'read' | 'write' | 'destructive'): boolean {
  if (access === 'off') return false;
  if (access === 'read') return effect === 'read';
  return true;
}

export function toView(ctx: Ctx, row: ConnectionRow, target: Target | null = resolveTarget(ctx, row.connector_id)): ConnectionView {
  const reviewed = target?.reviewed ?? false;
  const tools: ConnectorToolView[] = cachedTools(row).map((t) => {
    const effect = effectOf(target?.entry ?? null, t);
    return {
      name: t.name,
      title: t.title ?? t.annotations?.title ?? null,
      description: t.description ?? '',
      effect,
      exposed: row.status === 'connected' && toolAllowed(row.access, effect),
      autoRun: reviewed && effect === 'read',
    };
  });
  return {
    id: row.id,
    connectorId: row.connector_id,
    name: target?.name ?? row.connector_id,
    reviewed,
    status: row.status,
    accountLabel: row.account_label,
    authKind: row.auth_kind,
    access: row.access,
    tools,
    toolsFetchedAt: row.tools_fetched_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------- manual OAuth clients (owner-entered) ----------

export interface ManualClient { clientId: string; clientSecret: string | null }

interface ClientRow { connector_id: string; client_id: string; client_secret_sealed: string | null }

export function getManualClient(ctx: Ctx, connectorId: string): ManualClient | null {
  const row = ctx.db.prepare('SELECT connector_id, client_id, client_secret_sealed FROM connector_clients WHERE connector_id = ?')
    .get(connectorId) as ClientRow | undefined;
  if (!row) return null;
  let secret: string | null = null;
  if (row.client_secret_sealed) {
    try { secret = unseal(ctx.config, row.client_secret_sealed, `client:${connectorId}`); } catch { return null; }
  }
  return { clientId: row.client_id, clientSecret: secret };
}

export function configuredClientIds(ctx: Ctx): Set<string> {
  const rows = ctx.db.prepare('SELECT connector_id FROM connector_clients').all() as { connector_id: string }[];
  return new Set(rows.map((r) => r.connector_id));
}

export function saveManualClient(ctx: Ctx, ownerId: string, connectorId: string, client: ManualClient): void {
  const now = ctx.now();
  const sealed = client.clientSecret ? seal(ctx.config, client.clientSecret, `client:${connectorId}`) : null;
  ctx.db.prepare(
    `INSERT INTO connector_clients (connector_id, user_id, client_id, client_secret_sealed, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (connector_id) DO UPDATE SET user_id = excluded.user_id, client_id = excluded.client_id,
       client_secret_sealed = excluded.client_secret_sealed, updated_at = excluded.updated_at`,
  ).run(connectorId, ownerId, client.clientId, sealed, now, now);
}

export function deleteManualClient(ctx: Ctx, connectorId: string): void {
  ctx.db.prepare('DELETE FROM connector_clients WHERE connector_id = ?').run(connectorId);
}

// ---------- custom servers (owner-added, unreviewed) ----------

export function customView(row: CustomServerRow): CustomServerView {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    createdAt: row.created_at,
    monogram: monogramFor(row.name),
    ink: inkFor(row.id),
    reviewed: false,
  };
}

export function listCustomServers(ctx: Ctx): CustomServerRow[] {
  return ctx.db.prepare('SELECT * FROM connector_servers ORDER BY created_at, id').all() as unknown as CustomServerRow[];
}

export function customServerByUrl(ctx: Ctx, url: string): CustomServerRow | null {
  return (ctx.db.prepare('SELECT * FROM connector_servers WHERE url = ?').get(url) as CustomServerRow | undefined) ?? null;
}

export function createCustomServer(ctx: Ctx, ownerId: string, name: string, url: string): CustomServerRow {
  const row: CustomServerRow = { id: `custom-${newId()}`, user_id: ownerId, name, url, created_at: ctx.now() };
  ctx.db.prepare('INSERT INTO connector_servers (id, user_id, name, url, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(row.id, row.user_id, row.name, row.url, row.created_at);
  return row;
}

/** Removes the server and every user's connection to it. */
export function deleteCustomServer(ctx: Ctx, id: string): boolean {
  ctx.db.prepare('DELETE FROM connector_connections WHERE connector_id = ?').run(id);
  const r = ctx.db.prepare('DELETE FROM connector_servers WHERE id = ?').run(id);
  return Number(r.changes) > 0;
}
