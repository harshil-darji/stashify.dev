// OWNER: Slice A (auth server). Pairing codes: a signed-in device shows an 8-digit code, and
// another device types it to sign in as the same person. The DB keeps HMAC(sessionSecret, code),
// never the code. Codes last PAIRING_CODE_TTL_MS and work once; a user has at most
// MAX_LIVE_CODES live codes (the oldest is dropped).
import { createHmac, randomInt } from 'node:crypto';
import type { Ctx } from '../lib/http';
import { tx } from '../db/index';
import { PAIRING_CODE_LENGTH, PAIRING_CODE_TTL_MS, type PairingCodeResponse } from '../../shared/auth';

export const MAX_LIVE_CODES = 3;

const codeHash = (ctx: Ctx, code: string): string =>
  createHmac('sha256', ctx.config.sessionSecret).update(`pair:${code}`).digest('hex');

/** Digits only, exactly PAIRING_CODE_LENGTH of them (spaces and dashes are ignored), else null. */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const digits = input.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${PAIRING_CODE_LENGTH}}$`).test(digits) ? digits : null;
}

export function createPairingCode(ctx: Ctx, userId: string): PairingCodeResponse {
  const now = ctx.now();
  const expiresAt = now + PAIRING_CODE_TTL_MS;
  return tx(ctx.db, () => {
    // Keep at most MAX_LIVE_CODES - 1 live codes before adding this one; drop dead ones too.
    ctx.db.prepare('DELETE FROM pairing_codes WHERE user_id = ? AND (used_at IS NOT NULL OR expires_at <= ?)').run(userId, now);
    const live = ctx.db.prepare('SELECT code_hash FROM pairing_codes WHERE user_id = ? ORDER BY created_at DESC, rowid DESC').all(userId) as { code_hash: string }[];
    for (const old of live.slice(MAX_LIVE_CODES - 1)) ctx.db.prepare('DELETE FROM pairing_codes WHERE code_hash = ?').run(old.code_hash);
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = String(randomInt(0, 10 ** PAIRING_CODE_LENGTH)).padStart(PAIRING_CODE_LENGTH, '0');
      const res = ctx.db.prepare(
        'INSERT OR IGNORE INTO pairing_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      ).run(codeHash(ctx, code), userId, now, expiresAt);
      if (Number(res.changes) === 1) return { code, expiresAt };
    }
    throw new Error('Could not pick a free pairing code.');
  });
}

/** Spend a code. Returns the user it signs in as, or null when it is wrong, used or expired. */
export function redeemPairingCode(ctx: Ctx, input: unknown): string | null {
  const code = normalizePairingCode(input);
  if (!code) return null;
  const hash = codeHash(ctx, code);
  const now = ctx.now();
  const res = ctx.db.prepare(
    'UPDATE pairing_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?',
  ).run(now, hash, now);
  if (Number(res.changes) !== 1) return null;
  const row = ctx.db.prepare('SELECT user_id FROM pairing_codes WHERE code_hash = ?').get(hash) as { user_id: string } | undefined;
  return row?.user_id ?? null;
}
