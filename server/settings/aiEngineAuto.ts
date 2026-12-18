// Runs the pick from settings/aiEngine.ts with detection. Detection starts each tool once (its
// --version, its own status command), so it runs at most once per AUTO_PICK_INTERVAL_MS while
// nothing is set up, and callers share one run that is in flight.
import type { Ctx } from '../lib/http';
import { cliSetup } from '../ai/provider/index';
import { detectEngines } from '../ai/provider/cli';
import { ownerId } from '../auth/roles';
import { applyAutoPick, autoPickWanted } from './aiEngine';
import type { CliEngine } from '../../shared/aiEngine';

export const AUTO_PICK_INTERVAL_MS = 30_000;

const runs = new WeakMap<Ctx, { at: number; run: Promise<CliEngine | null> | null }>();

/** Detects the tools and picks one for the owner when nothing is set up. Never throws. */
export function autoPickEngine(ctx: Ctx, userId: string, now = Date.now()): Promise<CliEngine | null> {
  if (!autoPickWanted(ctx, userId)) return Promise.resolve(null);
  const last = runs.get(ctx);
  if (last?.run) return last.run;
  if (last && now - last.at < AUTO_PICK_INTERVAL_MS) return Promise.resolve(null);
  const run = detectEngines(cliSetup(ctx))
    .then((found) => applyAutoPick(ctx, userId, found))
    .catch(() => null)
    .finally(() => { runs.set(ctx, { at: Date.now(), run: null }); });
  runs.set(ctx, { at: now, run });
  return run;
}

/** At start-up: pick for the owner, if there is one yet. */
export function autoPickAtStart(ctx: Ctx): Promise<CliEngine | null> {
  const id = ownerId(ctx.db);
  return id ? autoPickEngine(ctx, id) : Promise.resolve(null);
}

/** Waits for the pick at most `ms`, so a slow tool never holds a page up for long. */
export function autoPickWithin(ctx: Ctx, userId: string, ms: number): Promise<CliEngine | null> {
  return Promise.race([
    autoPickEngine(ctx, userId),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), ms).unref?.(); }),
  ]);
}
