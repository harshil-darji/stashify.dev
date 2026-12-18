// OWNER: Slice A (stub from Slice 0). Owner only: /api/admin/* (requireOwner → 403 owner_only).
import { Router } from 'express';
import type { Ctx } from '../lib/http';

export function adminRouter(_ctx: Ctx): Router {
  return Router();
}
