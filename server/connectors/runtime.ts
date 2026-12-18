// OWNER: Slice B (connectors server). The real ConnectorRuntime the chat tool loop uses.
//
// toolsForUser offers the tools of the user's connected, enabled connections under their
// access setting. callTool re-checks everything at call time (ownership, status, access, that
// the tool still exists and its effect is allowed) and never throws for tool errors.
import type { Ctx } from '../lib/http';
import type { ToolSpec } from '../ai/provider/types';
import { MAX_TOOLS_OFFERED } from '../../shared/connectors';
import type { ChatToolBinding, ConnectorCallResult, ConnectorRuntime } from './contract';
import { effectOf, exposedNameFor, type CachedTool } from './classify';
import { callMcpTool, classifyMcpError, listAllTools, mcpErrorMessage, toResult, withClient, type ClientOptions } from './mcp';
import { accessToken, markNeedsAuth } from './oauth';
import {
  cachedTools, getConnection, resolveTarget, saveTools, toolAllowed, updateConnection,
  type ConnectionRow, type Target,
} from './store';

export const TOOLS_CACHE_MS = 60 * 60_000;
export const TOOLS_REFETCH_TIMEOUT_MS = 8_000;
const MAX_DESCRIPTION = 1000;

/** The connection can't be used until the person signs in again (status is now needs_auth). */
export class NeedsSignInError extends Error {}
/** Access could not be renewed right now (network or server trouble); the sign-in still stands. */
export class RenewFailedError extends Error {}

function noToken(ctx: Ctx, connectionId: string, target: Target): Error {
  const row = ctx.db.prepare('SELECT status FROM connector_connections WHERE id = ?').get(connectionId) as { status: string } | undefined;
  return row?.status === 'needs_auth'
    ? new NeedsSignInError(`${target.name} needs you to sign in again.`)
    : new RenewFailedError(`Could not reach ${target.name} to renew access.`);
}

/**
 * Runs fn against the connection's server with its credentials. On a 401 it refreshes once
 * (OAuth) and retries; if that fails too the connection is marked needs_auth.
 */
export async function withConnection<T>(
  ctx: Ctx, row: ConnectionRow, target: Target, fn: Parameters<typeof withClient<T>>[3], opts: ClientOptions = {},
): Promise<T> {
  const endpoint = { url: target.url, custom: !!target.custom };
  if (row.auth_kind === 'none') return withClient(ctx, endpoint, {}, fn, opts);
  const token = await accessToken(ctx, row.id);
  if (!token) throw noToken(ctx, row.id, target);
  try {
    return await withClient(ctx, endpoint, { Authorization: `Bearer ${token}` }, fn, opts);
  } catch (e) {
    if (classifyMcpError(e) !== 'unauthorized') throw e;
    if (row.auth_kind === 'oauth') {
      const fresh = await accessToken(ctx, row.id, { staleToken: token });
      if (!fresh) throw noToken(ctx, row.id, target);
      if (fresh !== token) {
        try {
          return await withClient(ctx, endpoint, { Authorization: `Bearer ${fresh}` }, fn, opts);
        } catch (e2) {
          if (classifyMcpError(e2) !== 'unauthorized') throw e2;
        }
      }
    }
    markNeedsAuth(ctx, row.id, `${target.name} asked you to sign in again.`);
    throw new NeedsSignInError(`${target.name} needs you to sign in again.`);
  }
}

/** Fetches tools/list for the connection and caches it. Throws on failure (after noting it). */
export async function refreshConnectionTools(ctx: Ctx, row: ConnectionRow, target: Target, opts: ClientOptions = {}): Promise<CachedTool[]> {
  try {
    const tools = await withConnection(ctx, row, target, (c) => listAllTools(c, opts), opts);
    saveTools(ctx, row.id, tools);
    return tools;
  } catch (e) {
    if (!(e instanceof NeedsSignInError)) {
      updateConnection(ctx, row.id, { last_error: `Could not list ${target.name}'s tools: ${mcpErrorMessage(e)}` });
    }
    throw e;
  }
}

function toSpec(name: string, target: Target, tool: CachedTool): ToolSpec {
  const about = (tool.title ? `${tool.title}: ` : '') + (tool.description || tool.annotations?.title || tool.name);
  const description = `[${target.name}] ${about}`.slice(0, MAX_DESCRIPTION);
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object'
    ? tool.inputSchema
    : { type: 'object', properties: {} };
  return { name, description, parameters: schema };
}

function anySignal(signals: (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((s): s is AbortSignal => !!s));
}

async function toolsForRow(ctx: Ctx, row: ConnectionRow, target: Target, signal?: AbortSignal): Promise<CachedTool[]> {
  const fresh = row.tools_fetched_at !== null && ctx.now() - row.tools_fetched_at < TOOLS_CACHE_MS;
  if (fresh) return cachedTools(row);
  try {
    return await refreshConnectionTools(ctx, row, target, {
      signal: anySignal([signal, AbortSignal.timeout(TOOLS_REFETCH_TIMEOUT_MS)]),
      timeoutMs: TOOLS_REFETCH_TIMEOUT_MS,
    });
  } catch (e) {
    if (e instanceof NeedsSignInError) return [];
    return cachedTools(row); // keep the stale cache
  }
}

const NOT_ALLOWED: ConnectorCallResult = { ok: false, text: 'This app is no longer connected or allowed.', sources: [] };

export const realRuntime: ConnectorRuntime = {
  async toolsForUser(ctx, userId, opts = {}) {
    const rows = ctx.db.prepare(
      "SELECT * FROM connector_connections WHERE user_id = ? AND status = 'connected' AND access <> 'off' ORDER BY created_at, id",
    ).all(userId) as unknown as ConnectionRow[];
    const withTargets = rows
      .map((row) => ({ row, target: resolveTarget(ctx, row.connector_id) }))
      .filter((x): x is { row: ConnectionRow; target: Target } => !!x.target);
    const lists = await Promise.all(withTargets.map(({ row, target }) => toolsForRow(ctx, row, target, opts.signal)));
    const taken = new Set<string>();
    const out: ChatToolBinding[] = [];
    withTargets.forEach(({ row, target }, i) => {
      for (const tool of lists[i]) {
        if (out.length >= MAX_TOOLS_OFFERED) return;
        const effect = effectOf(target.entry, tool);
        if (!toolAllowed(row.access, effect)) continue;
        const exposedName = exposedNameFor(target.id, tool.name, taken);
        out.push({
          exposedName,
          connectionId: row.id,
          connectorId: target.id,
          connectorName: target.name,
          toolName: tool.name,
          effect,
          reviewed: target.reviewed,
          spec: toSpec(exposedName, target, tool),
        });
      }
    });
    return out;
  },

  async callTool(ctx, userId, call, args, opts = {}) {
    const row = getConnection(ctx, userId, call.connectionId);
    const target = row ? resolveTarget(ctx, row.connector_id) : null;
    if (!row || !target || row.status !== 'connected' || row.access === 'off') return NOT_ALLOWED;
    const tool = cachedTools(row).find((t) => t.name === call.toolName);
    if (!tool || !toolAllowed(row.access, effectOf(target.entry, tool))) return NOT_ALLOWED;
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      const r = await withConnection(ctx, row, target, (c) => callMcpTool(c, tool.name, safeArgs, opts), opts);
      return toResult(r);
    } catch (e) {
      if (e instanceof NeedsSignInError) {
        return { ok: false, text: `${target.name} needs you to sign in again in Settings, Connect apps.`, sources: [] };
      }
      const kind = e instanceof RenewFailedError ? 'unreachable' : classifyMcpError(e);
      const msg = kind === 'unreachable' ? `Could not reach ${target.name}.` : `${target.name} could not run ${tool.name}: ${mcpErrorMessage(e)}`;
      updateConnection(ctx, row.id, { last_error: msg });
      return { ok: false, text: msg, sources: [] };
    }
  },
};
