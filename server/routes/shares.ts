// OWNER: S16 share-export. Two routers: publicShareRouter (no auth: /api/public/shares/:token
// and GET /api/assets/:id?share=<token>, which must call next() when no ?share= is given)
// and sharesRouter (signed-in: /api/notes/:id/share GET/POST/DELETE).
import { Router } from 'express';
import type { Ctx } from '../lib/http';

export function publicShareRouter(_ctx: Ctx): Router {
  return Router();
}

export function sharesRouter(_ctx: Ctx): Router {
  return Router();
}
