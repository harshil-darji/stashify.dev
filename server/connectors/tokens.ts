// OWNER: Slice B (connectors server). Pasted tokens (checked with whoami and tools/list) and
// servers that need no sign-in.
import type { Ctx } from '../lib/http';
import { HttpError } from '../lib/http';
import type { WhoAmI } from './catalog';
import { classifyMcpError, listAllTools, mcpErrorMessage, withClient } from './mcp';
import {
  getConnection, saveCredentials, saveTools, updateConnection, upsertConnection,
  type ConnectionRow, type Target,
} from './store';
import { guardedFetch } from './urls';
import type { CachedTool } from './classify';

const WHOAMI_TIMEOUT_MS = 10_000;

export type WhoAmIResult = { status: 'ok'; label: string | null } | { status: 'rejected' } | { status: 'unreachable' };

function pick(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** First non-empty string (or number) at one of the dotted paths. */
export function labelFrom(json: unknown, paths: string[]): string | null {
  for (const p of paths) {
    const v = pick(json, p);
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** Calls the vendor's "who am I" endpoint with the token; 401/403 means the token is wrong. */
export async function runWhoami(ctx: Ctx, w: WhoAmI, token: string, scheme = w.tokenScheme ?? 'Bearer'): Promise<WhoAmIResult> {
  const fetchFn = guardedFetch({ custom: false, allowLoopback: !!ctx.config.connectors?.allowLoopback, timeoutMs: WHOAMI_TIMEOUT_MS });
  let res: Response;
  try {
    res = await fetchFn(w.url, {
      method: w.method,
      headers: { ...(w.headers ?? {}), authorization: `${scheme} ${token}`.trim() },
      ...(w.body !== undefined && w.method === 'POST' ? { body: w.body } : {}),
    });
  } catch {
    return { status: 'unreachable' };
  }
  if (res.status === 401 || res.status === 403) { await res.body?.cancel(); return { status: 'rejected' }; }
  if (res.status >= 500) { await res.body?.cancel(); return { status: 'unreachable' }; }
  if (!res.ok) { await res.body?.cancel(); return { status: 'rejected' }; }
  let json: unknown = null;
  try { json = await res.json(); } catch { /* label stays empty */ }
  // GraphQL APIs answer 200 with an errors list for a bad key.
  if (json && typeof json === 'object' && Array.isArray((json as { errors?: unknown }).errors) && !(json as { data?: unknown }).data) {
    return { status: 'rejected' };
  }
  return { status: 'ok', label: labelFrom(json, w.labelPaths) };
}

const rejected = (name: string) => new HttpError(400, 'token_rejected', `${name} did not accept that token.`);
const unreachable = (name: string) => new HttpError(502, 'server_unreachable', `Could not reach ${name}. Try again in a moment.`);

async function probeTools(ctx: Ctx, target: Target, headers: Record<string, string>): Promise<CachedTool[]> {
  return withClient(ctx, { url: target.url, custom: !!target.custom }, headers, (c) => listAllTools(c));
}

/**
 * Connects with a pasted token: whoami (when the entry has one), then tools/list with
 * `Authorization: Bearer <token>`. Only a token that passes both is saved (sealed).
 */
export async function connectWithToken(ctx: Ctx, userId: string, target: Target, token: string): Promise<ConnectionRow> {
  const whoami = target.entry?.pasteToken?.whoami;
  let label: string | null = null;
  if (whoami) {
    const r = await runWhoami(ctx, whoami, token);
    if (r.status === 'rejected') throw rejected(target.name);
    if (r.status === 'unreachable') throw unreachable(target.name);
    label = r.label;
  }
  let tools: CachedTool[];
  try {
    tools = await probeTools(ctx, target, { Authorization: `Bearer ${token}` });
  } catch (e) {
    const kind = classifyMcpError(e);
    if (kind === 'unauthorized') throw rejected(target.name);
    if (kind === 'blocked') throw new HttpError(400, 'bad_url', mcpErrorMessage(e));
    throw unreachable(target.name);
  }
  const conn = upsertConnection(ctx, userId, target, 'token');
  saveCredentials(ctx, conn.id, { kind: 'token', token });
  saveTools(ctx, conn.id, tools);
  updateConnection(ctx, conn.id, { status: 'connected', auth_kind: 'token', account_label: label, last_error: null });
  return getConnection(ctx, userId, conn.id)!;
}

/**
 * Connects a server that needs no sign-in (tools/list with no credentials). Returns
 * 'unauthorized' when the server asks for sign-in instead (custom servers then use OAuth).
 */
export async function connectWithoutAuth(
  ctx: Ctx, userId: string, target: Target,
): Promise<{ status: 'connected'; connection: ConnectionRow } | { status: 'unauthorized' }> {
  let tools: CachedTool[];
  try {
    tools = await probeTools(ctx, target, {});
  } catch (e) {
    const kind = classifyMcpError(e);
    if (kind === 'unauthorized') return { status: 'unauthorized' };
    if (kind === 'blocked') throw new HttpError(400, 'bad_url', mcpErrorMessage(e));
    throw unreachable(target.name);
  }
  const conn = upsertConnection(ctx, userId, target, 'none');
  saveCredentials(ctx, conn.id, null);
  saveTools(ctx, conn.id, tools);
  updateConnection(ctx, conn.id, { status: 'connected', auth_kind: 'none', account_label: null, last_error: null });
  return { status: 'connected', connection: getConnection(ctx, userId, conn.id)! };
}
