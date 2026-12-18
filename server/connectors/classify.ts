// OWNER: Slice B (connectors server). Read/write classification and model-facing tool names.
import { createHash } from 'node:crypto';
import type { ToolEffect } from '../../shared/connectors';
import type { CatalogEntry } from './catalog';

/** What we cache from tools/list for each tool. */
export interface CachedTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown> | null;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string } | null;
}

/**
 * The effect of a tool, in order: the curated per-tool effect, a curated read-only server,
 * the destructive hint, the read-only hint; anything else counts as a write. Custom servers
 * (entry null) go by annotations, but always ask before running anyway.
 */
export function effectOf(entry: Pick<CatalogEntry, 'toolEffects' | 'readOnlyServer'> | null, tool: Pick<CachedTool, 'name' | 'annotations'>): ToolEffect {
  const curated = entry?.toolEffects?.[tool.name];
  if (curated) return curated;
  if (entry?.readOnlyServer) return 'read';
  if (tool.annotations?.destructiveHint === true) return 'destructive';
  if (tool.annotations?.readOnlyHint === true) return 'read';
  return 'write';
}

const MAX_NAME = 64;

function shortHash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 4);
}

/**
 * The name the model sees: `<connector id, - as _>__<tool>`, limited to [A-Za-z0-9_-] and
 * 64 characters (long names are cut and get a 4-hex hash), with _2, _3... on collision.
 * Adds the chosen name to `taken`.
 */
export function exposedNameFor(connectorId: string, toolName: string, taken: Set<string>): string {
  const prefix = connectorId.replace(/-/g, '_').replace(/[^A-Za-z0-9_]/g, '_');
  const tool = toolName.replace(/[^A-Za-z0-9_-]/g, '_') || 'tool';
  let base = `${prefix}__${tool}`;
  if (base.length > MAX_NAME) {
    const h = shortHash(`${connectorId}\u0000${toolName}`);
    const room = MAX_NAME - h.length - 1 - 2; // "_" + hash, "__" between parts
    const p = prefix.slice(0, Math.min(prefix.length, Math.max(8, Math.floor(room / 2))));
    const t = tool.slice(0, room - p.length);
    base = `${p}__${t}_${h}`;
  }
  let name = base;
  for (let n = 2; taken.has(name); n++) {
    const suffix = `_${n}`;
    name = base.slice(0, MAX_NAME - suffix.length) + suffix;
  }
  taken.add(name);
  return name;
}
