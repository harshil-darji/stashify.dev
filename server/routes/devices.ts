// OWNER: Slice A (stub from Slice 0). Signed in: /api/devices*, /api/account/pairing-code, /api/account/password.
import { Router } from 'express';
import type { Ctx } from '../lib/http';

export function devicesRouter(_ctx: Ctx): Router {
  return Router();
}
