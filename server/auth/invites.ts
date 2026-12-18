// OWNER: Slice A (auth server). Invites: a 32-byte base64url token, stored as sha256, valid for
// INVITE_TTL_MS and usable once. An invite may be bound to one email address. The raw token is
// only ever placed in the invite URL returned to the owner when it is created.
import type { DB } from '../db/index';
import type { Ctx } from '../lib/http';
import { newId, randomToken, sha256 } from '../lib/ids';
import { INVITE_TTL_MS, SIGNIN_PAGES, type InviteInfo, type InviteSummary } from '../../shared/auth';

/** Used and expired invites stay listed (and in the table) this long past their expiry. */
export const INVITE_KEEP_MS = 30 * 24 * 3600_000;

interface InviteRow {
  id: string; user_id: string; token_hash: string; email: string | null;
  created_at: number; expires_at: number; used_at: number | null; used_by: string | null;
}

export const hashInviteToken = (token: string): string => sha256(token);

/** A plausible invite token from untrusted input, or null. */
export function readInviteToken(v: unknown): string | null {
  return typeof v === 'string' && v.length >= 16 && v.length <= 200 && /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
}

function summary(db: DB, r: InviteRow): InviteSummary {
  const usedBy = r.used_by
    ? (db.prepare('SELECT email FROM users WHERE id = ?').get(r.used_by) as { email: string } | undefined)?.email ?? null
    : null;
  return { id: r.id, email: r.email, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at, usedByEmail: usedBy };
}

export function createInvite(ctx: Ctx, ownerId: string, email: string | null): { invite: InviteSummary; token: string; url: string } {
  const token = randomToken(32);
  const id = newId();
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO invites (id, user_id, token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, ownerId, hashInviteToken(token), email, now, now + INVITE_TTL_MS);
  const row = ctx.db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as unknown as InviteRow;
  return { invite: summary(ctx.db, row), token, url: `${ctx.config.publicUrl}${SIGNIN_PAGES.invite(token)}` };
}

/** Invites worth showing the owner: newest first, dropping ones long past expiry. */
export function listInvites(ctx: Ctx): InviteSummary[] {
  const rows = ctx.db.prepare('SELECT * FROM invites WHERE expires_at > ? ORDER BY created_at DESC, id').all(ctx.now() - INVITE_KEEP_MS) as unknown as InviteRow[];
  return rows.map((r) => summary(ctx.db, r));
}

export function deleteInvite(db: DB, id: string): boolean {
  return Number(db.prepare('DELETE FROM invites WHERE id = ?').run(id).changes) === 1;
}

/** True when the invite with this hash can create an account for `email` now. */
export function inviteUsable(ctx: Ctx, hash: string, email: string | null): boolean {
  const row = ctx.db.prepare('SELECT email, expires_at, used_at FROM invites WHERE token_hash = ?').get(hash) as
    | { email: string | null; expires_at: number; used_at: number | null }
    | undefined;
  if (!row || row.used_at !== null || row.expires_at <= ctx.now()) return false;
  if (row.email && (!email || row.email.toLowerCase() !== email.toLowerCase())) return false;
  return true;
}

/**
 * Mark the invite used by `userId`. Single use: the UPDATE only matches an unused, unexpired
 * row, so two concurrent sign-ups can't both spend it. Returns false when it no longer applies.
 */
export function consumeInvite(db: DB, hash: string, userId: string, now: number): boolean {
  const res = db.prepare(
    'UPDATE invites SET used_at = ?, used_by = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
  ).run(now, userId, hash, now);
  return Number(res.changes) === 1;
}

/** What the sign-in page may show about an invite link. Never says why one is invalid. */
export function inviteInfo(ctx: Ctx, token: unknown): InviteInfo {
  const t = readInviteToken(token);
  const invalid: InviteInfo = { valid: false, email: null, expiresAt: null };
  if (!t) return invalid;
  const row = ctx.db.prepare('SELECT email, expires_at, used_at FROM invites WHERE token_hash = ?').get(hashInviteToken(t)) as
    | { email: string | null; expires_at: number; used_at: number | null }
    | undefined;
  if (!row || row.used_at !== null || row.expires_at <= ctx.now()) return invalid;
  return { valid: true, email: row.email, expiresAt: row.expires_at };
}
