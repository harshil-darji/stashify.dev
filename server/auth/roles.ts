// OWNER: Slice 0 (coordinator). Account roles: exactly one owner per instance (DB-enforced).
import type { RequestHandler } from 'express';
import type { DB } from '../db/index';
import { currentUser, type Ctx } from '../lib/http';

/** True when `userId` is the instance owner. */
export function isOwner(db: DB, userId: string): boolean {
  const row = db.prepare("SELECT 1 AS ok FROM users WHERE id = ? AND role = 'owner'").get(userId) as { ok: number } | undefined;
  return !!row;
}

/** The owner's user id, or null when no account exists yet. */
export function ownerId(db: DB): string | null {
  const row = db.prepare("SELECT id FROM users WHERE role = 'owner' LIMIT 1").get() as { id: string } | undefined;
  return row?.id ?? null;
}

/** Mount after requireUser. Anyone but the owner gets 403 owner_only. */
export function requireOwner(ctx: Ctx): RequestHandler {
  return (_req, res, next) => {
    const user = currentUser(res);
    if (!isOwner(ctx.db, user.id)) {
      res.status(403).json({ error: 'owner_only', message: 'Only the owner of this site can do that.' });
      return;
    }
    next();
  };
}
