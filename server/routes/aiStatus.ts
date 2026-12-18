// OWNER: S04 ai-provider. GET /api/ai/status (signed-in): kill switch, provider, model,
// vision, web search, TTS and this month's usage. Never exposes keys or the base URL.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { currentUser, h } from '../lib/http';
import { ROUTES } from '../../shared/api';
import { buildAiStatus } from '../ai/provider/status';
import { autoPickWithin } from '../settings/aiEngineAuto';
import { autoPickWanted } from '../settings/aiEngine';

/** How long the status waits for the owner's tools to be found when no AI is set up yet. */
export const AUTO_PICK_WAIT_MS = 8_000;

export function aiStatusRouter(ctx: Ctx): Router {
  const r = Router();
  r.get(ROUTES.aiStatus, h(async (_req, res) => {
    const user = currentUser(res);
    res.set('Cache-Control', 'no-store');
    // Nothing set up yet: use the owner's signed-in command-line tool, if there is one.
    if (autoPickWanted(ctx, user.id)) {
      const picked = await autoPickWithin(ctx, user.id, AUTO_PICK_WAIT_MS);
      if (picked) console.log(`[ai] no AI was set up; the owner's ${picked.slice(4)} command-line tool now answers.`);
    }
    res.json(buildAiStatus(ctx, user.id));
  }));
  return r;
}
