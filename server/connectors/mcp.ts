// OWNER: Slice B (connectors server). MCP client over streamable HTTP.
//
// One short-lived client per operation: connect, run, close. Every request goes through
// guardedFetch (URL policy, timeout, body cap; DNS check and no redirects for custom servers).
// Authentication is the caller's: pass the Authorization header in `headers`.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Ctx } from '../lib/http';
import { APP_NAME } from '../../shared/brand';
import { TOOL_RESULT_STORE_CHARS } from '../../shared/connectors';
import type { ConnectorCallResult, ConnectorSource } from './contract';
import type { CachedTool } from './classify';
import { BlockedFetchError, guardedFetch } from './urls';

export interface McpEndpoint { url: string; custom: boolean }

export const LIST_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
const MAX_TOOLS = 200;
const MAX_PAGES = 20;

export interface ClientOptions { signal?: AbortSignal; timeoutMs?: number }

/** Runs fn with a connected MCP client and always closes it. */
export async function withClient<T>(
  ctx: Ctx, target: McpEndpoint, headers: Record<string, string>, fn: (c: Client) => Promise<T>, opts: ClientOptions = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? LIST_TIMEOUT_MS;
  const fetchFn = guardedFetch({
    custom: target.custom,
    allowLoopback: !!ctx.config.connectors?.allowLoopback,
    // Generous per request: the call's own timeout below is what limits a run.
    timeoutMs: timeoutMs + 5_000,
  });
  const client = new Client({ name: APP_NAME, version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(target.url), {
    requestInit: { headers },
    fetch: fetchFn,
  });
  try {
    await client.connect(transport, { signal: opts.signal, timeout: Math.min(timeoutMs, LIST_TIMEOUT_MS) });
    return await fn(client);
  } finally {
    // Let a stateful server drop its session now instead of waiting for it to time out.
    if (transport.sessionId) await transport.terminateSession().catch(() => { /* best effort */ });
    await client.close().catch(() => { /* already closed */ });
  }
}

type RawTool = {
  name: string; title?: string; description?: string; inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
};

export function toCachedTool(t: RawTool): CachedTool {
  const a = t.annotations;
  return {
    name: String(t.name),
    title: typeof t.title === 'string' ? t.title : null,
    description: typeof t.description === 'string' ? t.description.slice(0, 4000) : '',
    inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : null,
    annotations: a
      ? {
          ...(typeof a.readOnlyHint === 'boolean' ? { readOnlyHint: a.readOnlyHint } : {}),
          ...(typeof a.destructiveHint === 'boolean' ? { destructiveHint: a.destructiveHint } : {}),
          ...(typeof a.title === 'string' ? { title: a.title } : {}),
        }
      : null,
  };
}

/** tools/list, following pages, up to 200 tools. */
export async function listAllTools(client: Client, opts: ClientOptions = {}): Promise<CachedTool[]> {
  const out: CachedTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES && out.length < MAX_TOOLS; page++) {
    const r = await client.listTools(cursor ? { cursor } : undefined, { signal: opts.signal, timeout: opts.timeoutMs ?? LIST_TIMEOUT_MS });
    for (const t of r.tools) {
      if (out.length >= MAX_TOOLS) break;
      if (typeof t.name === 'string' && t.name) out.push(toCachedTool(t as RawTool));
    }
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out;
}

export type McpToolResult = Awaited<ReturnType<Client['callTool']>>;

export async function callMcpTool(
  client: Client, name: string, args: Record<string, unknown>, opts: ClientOptions = {},
): Promise<McpToolResult> {
  return client.callTool({ name, arguments: args }, undefined, { signal: opts.signal, timeout: opts.timeoutMs ?? CALL_TIMEOUT_MS });
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function isHttps(uri: unknown): uri is string {
  if (typeof uri !== 'string') return false;
  try { return new URL(uri).protocol === 'https:'; } catch { return false; }
}

/** Turns an MCP tool result into text plus https sources, clipped for storage. */
export function toResult(r: McpToolResult): ConnectorCallResult {
  const parts: string[] = [];
  const sources: ConnectorSource[] = [];
  const addSource = (s: ConnectorSource) => {
    if (!sources.some((x) => x.url === s.url)) sources.push(s);
  };
  const content = Array.isArray((r as { content?: unknown }).content) ? (r as { content: unknown[] }).content : [];
  for (const raw of content) {
    const b = raw as Record<string, unknown>;
    switch (b?.type) {
      case 'text':
        if (typeof b.text === 'string') parts.push(b.text);
        break;
      case 'image':
        parts.push('[image omitted]');
        break;
      case 'audio':
        parts.push('[audio omitted]');
        break;
      case 'resource_link':
        if (isHttps(b.uri)) {
          const title = typeof b.title === 'string' ? b.title : typeof b.name === 'string' ? b.name : b.uri;
          addSource({ url: b.uri, title, ...(typeof b.description === 'string' ? { snippet: clip(b.description, 300) } : {}) });
        }
        break;
      case 'resource': {
        const res = (b.resource ?? {}) as Record<string, unknown>;
        if (typeof res.text === 'string') parts.push(res.text);
        else if (typeof res.blob === 'string') parts.push('[file omitted]');
        if (isHttps(res.uri)) {
          const title = typeof res.title === 'string' ? res.title : typeof res.name === 'string' ? res.name : res.uri;
          addSource({ url: res.uri, title });
        }
        break;
      }
      default:
        break;
    }
  }
  const structured = (r as { structuredContent?: unknown }).structuredContent;
  if (!parts.length && structured && typeof structured === 'object') parts.push(JSON.stringify(structured));
  if (!parts.length && 'toolResult' in (r as object)) parts.push(JSON.stringify((r as { toolResult: unknown }).toolResult));
  const text = clip(parts.join('\n\n').trim(), TOOL_RESULT_STORE_CHARS);
  return { ok: !(r as { isError?: boolean }).isError, text, sources };
}

export type McpFailure = 'unauthorized' | 'unreachable' | 'blocked' | 'error';

/** What kind of failure an MCP call hit. 401/403 are 'unauthorized'. */
export function classifyMcpError(e: unknown): McpFailure {
  if (e instanceof BlockedFetchError) return 'blocked';
  if (e instanceof UnauthorizedError) return 'unauthorized';
  if (e instanceof StreamableHTTPError) {
    if (e.code === 401 || e.code === 403) return 'unauthorized';
    if (e.code === undefined || e.code === -1 || e.code >= 500) return 'unreachable';
    return 'error';
  }
  const err = e as { name?: string; code?: unknown; message?: string; cause?: unknown };
  if (e instanceof TypeError || err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'unreachable';
  if (err?.code === -32001) return 'unreachable'; // MCP request timeout
  if (err?.cause && err.cause !== e) {
    const inner = classifyMcpError(err.cause);
    if (inner !== 'error') return inner;
  }
  return 'error';
}

export function mcpErrorMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return clip(m.replace(/\s+/g, ' ').trim(), 200);
}
