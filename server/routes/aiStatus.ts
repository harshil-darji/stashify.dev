// OWNER: S04 ai-provider. GET /api/ai/status (signed-in): kill switch, provider, model,
// vision, web search, TTS and this month's usage. Never exposes keys or the base URL.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { currentUser, h } from '../lib/http';
import { ROUTES } from '../../shared/api';
import { buildAiStatus } from '../ai/provider/status';

export function aiStatusRouter(ctx: Ctx): Router {
  const r = Router();
  r.get(ROUTES.aiStatus, h((_req, res) => {
    const user = currentUser(res);
    res.set('Cache-Control', 'no-store');
    res.json(buildAiStatus(ctx, user.id));
  }));
  return r;
}
