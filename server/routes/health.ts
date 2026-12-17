// OWNER: S01 server-core.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { ROUTES } from '../../shared/api';

export function healthRouter(_ctx: Ctx): Router {
  const r = Router();
  r.get(ROUTES.health, (_req, res) => { res.json({ ok: true }); });
  return r;
}
