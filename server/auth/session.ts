// OWNER: S02 auth. Frozen exports: createSession, startSession, endSession, userFromRequest.
// Sessions: 32-byte random token in an httpOnly SameSite=Lax cookie; the DB keeps sha256(token).
// They last `sessionDays` and slide: at most once an hour a request refreshes last_seen_at,
// pushes expires_at forward and re-issues the cookie (when the caller has the response).
// Each session is also a device (migration 002): a public device_id, a name and the sign-in method.
import type { Request, Response } from 'express';
import type { Ctx } from '../lib/http';
import { randomBytes } from 'node:crypto';
import { randomToken, sha256 } from '../lib/ids';
import { readCookie, setCookie, clearCookie } from '../lib/cookies';
import { SESSION_COOKIE } from '../../shared/brand';
import { getUser, type UserRow } from './users';
import { describeUserAgent } from './devices';
import { INVITE_KEEP_MS } from './invites';
import type { SignInMethod } from '../../shared/auth';

/** How often a sliding session is refreshed (ms). */
export const SESSION_TOUCH_MS = 3600_000;

const lifetimeMs = (ctx: Ctx): number => ctx.config.sessionDays * 86400_000;
const secure = (ctx: Ctx): boolean => ctx.config.publicUrl.startsWith('https://');

export function createSession(ctx: Ctx, userId: string, userAgent?: string, method?: SignInMethod): string {
  const token = randomToken(32);
  const now = ctx.now();
  const ua = userAgent ? userAgent.slice(0, 300) : null;
  ctx.db.prepare(
    'INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, user_agent, device_id, device_name, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, now, now + lifetimeMs(ctx), now, ua, randomBytes(12).toString('hex'), describeUserAgent(ua), method ?? null);
  return token;
}

function setSessionCookie(ctx: Ctx, res: Response, token: string): void {
  setCookie(res, SESSION_COOKIE, token, { maxAgeMs: lifetimeMs(ctx), secure: secure(ctx) });
}

/**
 * Create a session and set the httpOnly cookie. Any session the request already carried is
 * deleted first, so a sign-in never reuses a token that existed before it (no fixation).
 */
export function startSession(ctx: Ctx, req: Request, res: Response, userId: string, method?: SignInMethod): void {
  const old = readCookie(req, SESSION_COOKIE);
  if (old) ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(old));
  const token = createSession(ctx, userId, req.headers['user-agent'], method);
  setSessionCookie(ctx, res, token);
}

export function endSession(ctx: Ctx, req: Request, res: Response): void {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token));
  clearCookie(res, SESSION_COOKIE, secure(ctx));
}

export interface SessionLookup {
  row: UserRow;
  token: string;
  /** True when this request slid the session forward (the cookie should be re-issued). */
  refreshed: boolean;
}

/** Resolve the request's session. Expired sessions are deleted and give null. */
export function lookupSession(ctx: Ctx, req: Request): SessionLookup | null {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || token.length > 200) return null;
  const hash = sha256(token);
  const row = ctx.db.prepare('SELECT user_id, expires_at, last_seen_at FROM sessions WHERE id_hash = ?').get(hash) as
    | { user_id: string; expires_at: number; last_seen_at: number }
    | undefined;
  if (!row) return null;
  const now = ctx.now();
  if (row.expires_at <= now) {
    ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(hash);
    return null;
  }
  const user = getUser(ctx.db, row.user_id);
  if (!user) return null;
  let refreshed = false;
  if (now - row.last_seen_at > SESSION_TOUCH_MS) {
    ctx.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?').run(now, now + lifetimeMs(ctx), hash);
    refreshed = true;
  }
  return { row: user, token, refreshed };
}

export function userFromRequest(ctx: Ctx, req: Request): UserRow | null {
  return lookupSession(ctx, req)?.row ?? null;
}

/** Like userFromRequest, but also re-issues the cookie when the session slid forward. */
export function userFromRequestSliding(ctx: Ctx, req: Request, res: Response): UserRow | null {
  const s = lookupSession(ctx, req);
  if (!s) return null;
  if (s.refreshed) setSessionCookie(ctx, res, s.token);
  return s.row;
}

/** sha256 of the request's session token (the sessions primary key), or null without a cookie. */
export function currentSessionHash(req: Request): string | null {
  const token = readCookie(req, SESSION_COOKIE);
  return token && token.length <= 200 ? sha256(token) : null;
}

/** Clear the session cookie without touching the database (the session row is already gone). */
export function clearSessionCookie(ctx: Ctx, res: Response): void {
  clearCookie(res, SESSION_COOKIE, secure(ctx));
}

/** Clear a cookie that no longer maps to a live session. */
export function clearStaleCookie(ctx: Ctx, req: Request, res: Response): void {
  if (readCookie(req, SESSION_COOKIE)) clearCookie(res, SESSION_COOKIE, secure(ctx));
}

/** Delete expired sessions, magic links, OAuth states, pairing codes and old invites. Cheap; called opportunistically. */
export function sweepExpired(ctx: Ctx): void {
  const now = ctx.now();
  ctx.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  // Keep used/expired magic links for a day so a reused link still reads as "used", not "unknown".
  ctx.db.prepare('DELETE FROM magic_links WHERE expires_at <= ?').run(now - 86400_000);
  ctx.db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now);
  ctx.db.prepare('DELETE FROM pairing_codes WHERE expires_at <= ?').run(now);
  ctx.db.prepare('DELETE FROM invites WHERE expires_at <= ?').run(now - INVITE_KEEP_MS);
}
