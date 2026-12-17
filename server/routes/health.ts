// OWNER: S01 server-core. Liveness + readiness in one: 200 {ok:true} when the database answers.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { ROUTES } from '../../shared/api';

export function healthRouter(ctx: Ctx): Router {
  const r = Router();
  r.get(ROUTES.health, (_req, res) => {
    try {
      ctx.db.prepare('SELECT 1').get();
    } catch {
      res.status(503).json({ ok: false, error: 'db_unavailable', message: 'The database is not answering.' });
      return;
    }
    res.json({ ok: true });
  });
  return r;
}
