// OWNER: Slice 0 (contracts). Frozen; add-only through the coordinator.
import { createHash } from 'node:crypto';
import type { Ctx } from '../lib/http';
import type { ToolSpec } from '../ai/provider/types';
import type { ToolEffect } from '../../shared/connectors';

export interface ChatToolBinding {
  exposedName: string;        // name given to the model
  connectionId: string;
  connectorId: string;
  connectorName: string;
  toolName: string;           // the MCP tool's own name
  effect: ToolEffect;
  reviewed: boolean;
  spec: ToolSpec;
}
export interface ConnectorSource { url: string; title: string; snippet?: string }
export interface ConnectorCallResult { ok: boolean; text: string; sources: ConnectorSource[] }

export interface ConnectorRuntime {
  /** Tools the user's enabled connections offer under their access setting (max MAX_TOOLS_OFFERED). */
  toolsForUser(ctx: Ctx, userId: string, opts?: { signal?: AbortSignal }): Promise<ChatToolBinding[]>;
  /** Re-checks ownership, status and access at call time. Never throws for tool errors (ok:false). */
  callTool(ctx: Ctx, userId: string, call: { connectionId: string; toolName: string },
           args: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<ConnectorCallResult>;
}

export function needsApproval(b: { reviewed: boolean; effect: ToolEffect }): boolean {
  return !b.reviewed || b.effect !== 'read';
}

/** JSON with object keys sorted recursively; arrays keep order. */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(norm)
    : x && typeof x === 'object'
      ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, norm((x as Record<string, unknown>)[k])]))
      : x;
  return JSON.stringify(norm(v));
}
export function argsHash(connectionId: string, toolName: string, args: unknown): string {
  return createHash('sha256').update(canonicalJson({ c: connectionId, t: toolName, a: args })).digest('hex');
}

let override: ConnectorRuntime | null = null;
export function setConnectorRuntimeOverride(r: ConnectorRuntime | null): void { override = r; }
export function connectorRuntimeOverride(): ConnectorRuntime | null { return override; }
