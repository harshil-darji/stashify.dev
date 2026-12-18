// OWNER: Slice B (stub from Slice 0). connectorsRouter is mounted after requireUser;
// connectorsPublicRouter carries only the OAuth callback (it reads the session itself).
import { Router } from 'express';
import type { Ctx } from '../lib/http';

export function connectorsRouter(_ctx: Ctx): Router {
  return Router();
}

export function connectorsPublicRouter(_ctx: Ctx): Router {
  return Router();
}
