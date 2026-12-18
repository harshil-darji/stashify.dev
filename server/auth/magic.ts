// OWNER: S02 auth. Magic-link sign-in: single-use tokens, stored hashed, 15-minute expiry.
import type { Ctx } from '../lib/http';
import { randomToken, sha256 } from '../lib/ids';
import { ROUTES } from '../../shared/api';
import { safeRedirect } from './redirect';

export const MAGIC_LINK_TTL_MS = 15 * 60_000;

/** Pragmatic email check: one @, no spaces or control chars, a dot in the domain, ≤ 254 chars. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const e = input.trim().toLowerCase();
  if (e.length < 3 || e.length > 254) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f<>()[\]\\,;:"]/.test(e)) return null;
  const m = /^([^@]+)@([^@]+)$/.exec(e);
  if (!m) return null;
  const [, local, domain] = m;
  if (local.length > 64) return null;
  if (!/^[a-z0-9.-]+$/.test(domain) && !/^[\p{L}\p{N}.-]+$/u.test(domain)) return null;
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return null;
  return e;
}

/**
 * Create a link for `email`; returns the raw token (only ever placed in the URL). An invite's
 * hash rides along so the account it may create is checked again when the link is used.
 */
export function createMagicLink(ctx: Ctx, email: string, redirectTo?: unknown, inviteHash?: string | null): string {
  const token = randomToken(32);
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO magic_links (token_hash, email, redirect_to, created_at, expires_at, invite_hash) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), email, safeRedirect(redirectTo), now, now + MAGIC_LINK_TTL_MS, inviteHash ?? null);
  return token;
}

export function magicLinkUrl(ctx: Ctx, token: string): string {
  return `${ctx.config.publicUrl}${ROUTES.auth.magicVerify}?token=${encodeURIComponent(token)}`;
}

/**
 * Atomically mark the token used. Returns the email and redirect, or null when the token is
 * unknown, expired or already used. node:sqlite is synchronous, so the UPDATE … WHERE used_at
 * IS NULL is the single-use guarantee even under concurrent requests.
 */
export function consumeMagicLink(ctx: Ctx, token: unknown): { email: string; redirectTo: string; inviteHash: string | null } | null {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
  const hash = sha256(token);
  const now = ctx.now();
  const res = ctx.db.prepare(
    'UPDATE magic_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
  ).run(now, hash, now);
  if (Number(res.changes) !== 1) return null;
  const row = ctx.db.prepare('SELECT email, redirect_to, invite_hash FROM magic_links WHERE token_hash = ?').get(hash) as
    | { email: string; redirect_to: string | null; invite_hash: string | null }
    | undefined;
  if (!row) return null;
  return { email: row.email, redirectTo: safeRedirect(row.redirect_to), inviteHash: row.invite_hash };
}
