// OWNER: S02 auth. Frozen exports: createSession, startSession, endSession, userFromRequest.
import type { Request, Response } from 'express';
import type { Ctx } from '../lib/http';
import { randomToken, sha256 } from '../lib/ids';
import { readCookie, setCookie, clearCookie } from '../lib/cookies';
import { SESSION_COOKIE } from '../../shared/brand';
import { getUser, type UserRow } from './users';

export function createSession(ctx: Ctx, userId: string, userAgent?: string): string {
  const token = randomToken(32);
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, now, now + ctx.config.sessionDays * 86400_000, now, userAgent ?? null);
  return token;
}

/** Create a session and set the httpOnly cookie. */
export function startSession(ctx: Ctx, req: Request, res: Response, userId: string): void {
  const token = createSession(ctx, userId, req.headers['user-agent']);
  setCookie(res, SESSION_COOKIE, token, {
    maxAgeMs: ctx.config.sessionDays * 86400_000,
    secure: ctx.config.publicUrl.startsWith('https://'),
  });
}

export function endSession(ctx: Ctx, req: Request, res: Response): void {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token));
  clearCookie(res, SESSION_COOKIE, ctx.config.publicUrl.startsWith('https://'));
}

export function userFromRequest(ctx: Ctx, req: Request): UserRow | null {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const row = ctx.db.prepare('SELECT user_id, expires_at, last_seen_at FROM sessions WHERE id_hash = ?').get(sha256(token)) as
    | { user_id: string; expires_at: number; last_seen_at: number }
    | undefined;
  if (!row) return null;
  const now = ctx.now();
  if (row.expires_at < now) {
    ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token));
    return null;
  }
  if (now - row.last_seen_at > 3600_000) {
    ctx.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(now, sha256(token));
  }
  return getUser(ctx.db, row.user_id);
}
