// The owner's AI engine choice, kept in prefs_json under AI_ENGINE_KEY (never part of Prefs).
//   server    the server's own provider (env), even when an own key is saved
//   own_key   the owner's own key/endpoint (Settings › AI)
//   cli:<id>  the owner's own subscription through an official command-line tool on the server,
//             run by one of the harness adapters (server/ai/harness). Ids saved before that
//             ('claude_cli', 'codex_cli', 'grok_cli') are read as 'cli:claude' and so on.
// SAFETY: only the instance owner can store or use a choice. For anyone else the stored value
// is ignored and getProvider behaves exactly as before (own key if saved, else the server's).
// A CLI engine runs the owner's signed-in tool; letting another account use it would spend the
// owner's subscription for them, which each provider's terms leave to that person alone.
import type { Ctx } from '../lib/http';
import { badRequest } from '../lib/http';
import { isOwner } from '../auth/roles';
import { readPrefsRaw, writePrefsRaw } from './prefs';
import { AI_ENGINE_MODEL_MAX, LEGACY_CLI_ENGINES, isCliEngine, normalizeEngine, type AiEngine, type CliEngine } from '../../shared/aiEngine';
import { knownCliEngine } from '../ai/provider/cli/engines';
import { signInMode } from '../auth/autoSignIn';

export const AI_ENGINE_KEY = '_aiEngine';

export interface StoredAiEngine {
  /** undefined = never chosen: the behaviour from before engines existed. */
  engine?: AiEngine;
  models: Partial<Record<CliEngine, string>>;
}

/** A saved or sent engine id in today's form, when this server knows it. */
function knownEngine(v: unknown): AiEngine | undefined {
  const e = normalizeEngine(v);
  if (!e) return undefined;
  if (isCliEngine(e) && !knownCliEngine(e)) return undefined;
  return e;
}

function stored(ctx: Ctx, userId: string): StoredAiEngine {
  const v = readPrefsRaw(ctx, userId)[AI_ENGINE_KEY];
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const engine = knownEngine(o.engine);
  const models: Partial<Record<CliEngine, string>> = {};
  const m = o.models && typeof o.models === 'object' ? (o.models as Record<string, unknown>) : {};
  for (const [k, val] of Object.entries(m)) {
    const id = knownEngine(k);
    if (!id || !isCliEngine(id) || typeof val !== 'string' || !val) continue;
    // A legacy key never overrides a value saved under today's id.
    if (!(id in models) || !(k in LEGACY_CLI_ENGINES)) models[id] = val;
  }
  return { engine, models };
}

/** The saved choice. Non-owners always get the default (nothing chosen). */
export function getAiEngine(ctx: Ctx, userId: string): StoredAiEngine {
  if (!isOwner(ctx.db, userId)) return { models: {} };
  return stored(ctx, userId);
}

/** True while sign-in is set to "never": command-line engines don't run then. */
export function cliEnginesPaused(ctx: Ctx): boolean {
  return signInMode(ctx) === 'never';
}

/** The CLI engine (and its model) this user's AI runs on, or null. Owner only. */
export function cliEngineFor(ctx: Ctx, userId: string | null): { engine: CliEngine; model: string | null } | null {
  if (!userId) return null;
  // With sign-in set to "never", anyone who can open the address acts as the owner, so the
  // owner's own subscription stays off: it must only ever answer the owner.
  if (cliEnginesPaused(ctx)) return null;
  const s = getAiEngine(ctx, userId);
  if (!isCliEngine(s.engine) || !knownCliEngine(s.engine)) return null;
  return { engine: s.engine, model: s.models[s.engine] ?? null };
}

/** False only when the owner explicitly picked the server's provider over their own key. */
export function ownKeyAllowed(ctx: Ctx, userId: string | null): boolean {
  if (!userId) return true;
  return getAiEngine(ctx, userId).engine !== 'server';
}

export function validateCliModel(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw badRequest('The model name must be text.');
  const m = v.trim();
  if (!m) return null;
  // Passed as one argument (never through a shell); still keep it to a plain model name.
  if (m.length > AI_ENGINE_MODEL_MAX || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(m)) {
    throw badRequest('Use a plain model name, like the ones the tool lists.');
  }
  return m;
}

/** Save the owner's choice. 403-style refusal is the route's job; this refuses anyone else too. */
export function updateAiEngine(
  ctx: Ctx,
  userId: string,
  p: { engine?: unknown; models?: unknown },
): StoredAiEngine {
  if (!isOwner(ctx.db, userId)) throw badRequest('Only the owner can choose the AI engine.');
  const next = stored(ctx, userId);
  if (p.models !== undefined) {
    if (!p.models || typeof p.models !== 'object' || Array.isArray(p.models)) throw badRequest('models must be an object.');
    for (const [k, v] of Object.entries(p.models as Record<string, unknown>)) {
      const id = knownEngine(k);
      if (!id || !isCliEngine(id)) throw badRequest(`Unknown engine: ${k}.`);
      const m = validateCliModel(v);
      if (m) next.models[id] = m;
      else delete next.models[id];
    }
  }
  if (p.engine !== undefined) {
    const engine = knownEngine(p.engine);
    if (!engine) throw badRequest("engine must be 'server', 'own_key' or one of the command-line tools this server lists.");
    if (engine === 'own_key') {
      const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
      if (!row?.openai_key) throw badRequest('Add your own key in Settings › AI first.');
    }
    next.engine = engine;
  }
  const raw = readPrefsRaw(ctx, userId);
  const out: Record<string, unknown> = {};
  if (next.engine) out.engine = next.engine;
  if (Object.keys(next.models).length) out.models = next.models;
  if (Object.keys(out).length) raw[AI_ENGINE_KEY] = out;
  else delete raw[AI_ENGINE_KEY];
  writePrefsRaw(ctx, userId, raw);
  return next;
}

/** The effective choice to show: what's saved, else what the old rules pick. */
export function effectiveEngine(ctx: Ctx, userId: string): AiEngine {
  const s = getAiEngine(ctx, userId);
  if (s.engine === 'own_key') {
    const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
    return row?.openai_key ? 'own_key' : 'server';
  }
  if (s.engine) return s.engine;
  const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  return row?.openai_key ? 'own_key' : 'server';
}

// ---------------------------------------------------------------------------------------------
// Picking a command-line tool on its own. When the server has no AI of its own (AI_PROVIDER is
// none), the owner hasn't chosen an engine and has no own key, the first installed tool that
// says it is signed in becomes the owner's engine, so a fresh install answers with the owner's
// own Claude Code, Codex or Grok without a trip to Settings. Only the owner, never while sign-in
// is set to "never", and never over a choice the owner made (including "server").

/** Tools tried first, in this order; the rest follow in the settings row's order. */
export const AUTO_PICK_ORDER: readonly CliEngine[] = ['cli:claude', 'cli:codex', 'cli:grok'];

interface FoundEngine { id: CliEngine; installed: boolean; signedIn: boolean | null }

/** True when picking on the owner's behalf is allowed and nothing is set up yet. */
export function autoPickWanted(ctx: Ctx, userId: string): boolean {
  const ai = ctx.config.ai;
  if (ai.disabled || ai.provider !== 'none') return false;
  if (!isOwner(ctx.db, userId) || cliEnginesPaused(ctx)) return false;
  if (stored(ctx, userId).engine !== undefined) return false;
  const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  return !row?.openai_key;
}

/** The tool to pick from what was detected, or null. Only a tool that says it is signed in. */
export function chooseAutoEngine(found: readonly FoundEngine[]): CliEngine | null {
  const ready = found.filter((e) => e.installed && e.signedIn === true && knownCliEngine(e.id));
  const rank = (id: CliEngine) => {
    const i = AUTO_PICK_ORDER.indexOf(id);
    return i === -1 ? AUTO_PICK_ORDER.length : i;
  };
  // A stable sort keeps the row's order among the rest.
  return [...ready].sort((a, b) => rank(a.id) - rank(b.id))[0]?.id ?? null;
}

/** Saves the picked tool when that is still wanted. Returns what was saved, or null. */
export function applyAutoPick(ctx: Ctx, userId: string, found: readonly FoundEngine[]): CliEngine | null {
  if (!autoPickWanted(ctx, userId)) return null;
  const engine = chooseAutoEngine(found);
  if (!engine) return null;
  updateAiEngine(ctx, userId, { engine });
  return engine;
}
