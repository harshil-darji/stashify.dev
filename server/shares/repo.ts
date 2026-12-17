// OWNER: S16 share-export. Share-link storage. Every owner-side query is scoped by user_id;
// the public lookup only ever resolves one token to one live (not revoked, not deleted) note.
import type { Ctx } from '../lib/http';
import { randomToken } from '../lib/ids';
import { bool } from '../db/index';
import type { Share } from '../../shared/types';

/** 24 random bytes -> exactly 32 url-safe characters (192 bits; never guessable). */
export const SHARE_TOKEN_BYTES = 24;
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

export function newShareToken(): string {
  return randomToken(SHARE_TOKEN_BYTES);
}

interface ShareRow {
  token: string; note_id: string; user_id: string; with_thoughts: number; created_at: number; revoked_at: number | null;
}

const toShare = (r: ShareRow): Share => ({
  token: r.token, noteId: r.note_id, withThoughts: bool(r.with_thoughts), createdAt: r.created_at,
});

/** The live share of a note the user owns (caller has already checked ownership). */
export function getActiveShare(ctx: Ctx, userId: string, noteId: string): Share | null {
  const row = ctx.db
    .prepare('SELECT * FROM shares WHERE user_id = ? AND note_id = ? AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(userId, noteId) as ShareRow | undefined;
  return row ? toShare(row) : null;
}

/**
 * Create the note's link, or update "include margin notes" on the live one.
 * Toggling the option keeps the same link so anything already sent keeps working.
 */
export function upsertShare(ctx: Ctx, userId: string, noteId: string, withThoughts: boolean): Share {
  const live = getActiveShare(ctx, userId, noteId);
  if (live) {
    ctx.db.prepare('UPDATE shares SET with_thoughts = ? WHERE token = ? AND user_id = ?').run(withThoughts ? 1 : 0, live.token, userId);
    return { ...live, withThoughts };
  }
  const token = newShareToken();
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO shares (token, note_id, user_id, with_thoughts, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)',
  ).run(token, noteId, userId, withThoughts ? 1 : 0, now);
  return { token, noteId, withThoughts, createdAt: now };
}

/** Revoke every live link of the note. Returns how many were revoked. */
export function revokeShares(ctx: Ctx, userId: string, noteId: string): number {
  const r = ctx.db
    .prepare('UPDATE shares SET revoked_at = ? WHERE user_id = ? AND note_id = ? AND revoked_at IS NULL')
    .run(ctx.now(), userId, noteId);
  return Number(r.changes);
}

export interface ResolvedShare {
  token: string;
  noteId: string;
  userId: string;
  withThoughts: boolean;
}

/**
 * Resolve a public token. Null when the token is malformed, unknown, revoked, or its note
 * is deleted (or no longer belongs to the user who shared it).
 */
export function resolvePublicToken(ctx: Ctx, token: unknown): ResolvedShare | null {
  if (typeof token !== 'string' || !SHARE_TOKEN_RE.test(token)) return null;
  const row = ctx.db.prepare(
    `SELECT s.token, s.note_id, s.user_id, s.with_thoughts
       FROM shares s JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
      WHERE s.token = ? AND s.revoked_at IS NULL AND n.deleted_at IS NULL`,
  ).get(token) as Pick<ShareRow, 'token' | 'note_id' | 'user_id' | 'with_thoughts'> | undefined;
  if (!row || row.token !== token) return null;
  return { token: row.token, noteId: row.note_id, userId: row.user_id, withThoughts: bool(row.with_thoughts) };
}
