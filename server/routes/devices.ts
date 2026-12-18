// OWNER: Slice A (auth server). Signed in: /api/devices*, /api/account/pairing-code, /api/account/password
// (PUT sets or changes it; DELETE removes the owner's, refused when it would lock them out).
// Mounted after requireUser. Every lookup is scoped to the signed-in user (someone else's device is 404).
import { Router } from 'express';
import { currentUser, h, HttpError, badRequest, notFound, type Ctx } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { currentSessionHash, clearSessionCookie } from '../auth/session';
import { listDevices, renameDevice, revokeDevice, revokeOtherDevices } from '../auth/devices';
import { createPairingCode } from '../auth/pairing';
import { hashPassword, readPasswordInput, validatePassword, verifyPassword } from '../auth/password';
import { Throttle } from '../auth/throttle';
import { getUser } from '../auth/users';
import { isOwner } from '../auth/roles';
import { assertOwnerCanSignIn, signInMode } from '../auth/autoSignIn';
import {
  AUTH_ROUTES, LOGIN_LOCK_MS, LOGIN_MAX_FAILURES, RECENT_SIGNIN_MS,
  type DevicePatch, type DevicesResponse, type PairingCodeResponse, type RemovePasswordRequest, type SetPasswordRequest,
} from '../../shared/auth';

const DEVICE_PATH = AUTH_ROUTES.device(':id');

export function devicesRouter(ctx: Ctx): Router {
  const r = Router();
  const pairingPerUser = rateLimit({ windowMs: 10 * 60_000, max: 20, key: (req) => req.res?.locals.user?.id ?? null });
  // Wrong current passwords on the change form lock that form for the user, like sign-in does.
  const currentPw = new Throttle({ max: LOGIN_MAX_FAILURES, windowMs: 15 * 60_000, lockMs: LOGIN_LOCK_MS, now: () => ctx.now() });

  r.get(AUTH_ROUTES.devices, (req, res) => {
    const user = currentUser(res);
    res.setHeader('Cache-Control', 'no-store');
    const body: DevicesResponse = { devices: listDevices(ctx, user.id, currentSessionHash(req)) };
    res.json(body);
  });

  r.post(AUTH_ROUTES.revokeOthers, (req, res) => {
    const user = currentUser(res);
    const keep = currentSessionHash(req);
    res.json({ revoked: revokeOtherDevices(ctx, user.id, keep) });
  });

  r.patch(DEVICE_PATH, (req, res) => {
    const user = currentUser(res);
    const { name } = (req.body ?? {}) as Partial<DevicePatch>;
    const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
    if (!clean || [...clean].length > 60) throw badRequest('A device name is 1 to 60 characters.');
    const device = renameDevice(ctx, user.id, String(req.params.id), clean, currentSessionHash(req));
    if (!device) throw notFound('No such device.');
    res.json({ device });
  });

  r.delete(DEVICE_PATH, (req, res) => {
    const user = currentUser(res);
    const out = revokeDevice(ctx, user.id, String(req.params.id), currentSessionHash(req));
    if (!out.found) throw notFound('No such device.');
    if (out.current) clearSessionCookie(ctx, res);
    res.status(204).end();
  });

  r.post(AUTH_ROUTES.pairingCode, pairingPerUser, (_req, res) => {
    const user = currentUser(res);
    res.setHeader('Cache-Control', 'no-store');
    const body: PairingCodeResponse = createPairingCode(ctx, user.id);
    res.json(body);
  });

  /** Throws 429 locked / 403 wrong_password unless `given` is the user's current password. */
  const checkCurrentPassword = async (userId: string, stored: string, given: unknown): Promise<void> => {
    const key = `pwchange:${userId}`;
    const s = currentPw.check(key);
    if (s.locked) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait a few minutes and try again.', { retryAfterMs: s.retryAfterMs });
    const typed = readPasswordInput(given);
    if (!typed || !(await verifyPassword(typed, stored))) {
      const after = currentPw.fail(key);
      if (after.locked) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait a few minutes and try again.', { retryAfterMs: after.retryAfterMs });
      throw new HttpError(403, 'wrong_password', 'Your current password is not right.');
    }
    currentPw.succeed(key);
  };

  r.put(AUTH_ROUTES.password, h(async (req, res) => {
    const user = currentUser(res);
    const row = getUser(ctx.db, user.id);
    if (!row) throw notFound();
    const body = (req.body ?? {}) as Partial<SetPasswordRequest>;
    if (body.signOutOthers !== undefined && typeof body.signOutOthers !== 'boolean') throw badRequest('signOutOthers must be true or false.');
    const hash = currentSessionHash(req);
    if (row.password_hash) {
      await checkCurrentPassword(row.id, row.password_hash, body.currentPassword);
    } else if (res.locals.autoSignIn === true) {
      // Signed in automatically as the owner (this device already is the owner without any
      // password), so adding one gives nobody anything new.
    } else {
      // A first password: only right after signing in, so a borrowed open session can't add one.
      // A session made from a pairing code doesn't count: any open session can mint one.
      const session = hash
        ? (ctx.db.prepare('SELECT created_at, method FROM sessions WHERE id_hash = ?').get(hash) as { created_at: number; method: string | null } | undefined)
        : undefined;
      if (!session || session.method === 'pairing' || ctx.now() - session.created_at > RECENT_SIGNIN_MS) {
        throw new HttpError(403, 'reauth_required', 'Sign in again, then set your password within 10 minutes.');
      }
    }
    const password = validatePassword(body.password, row.email);
    const newHash = await hashPassword(password);
    ctx.db.prepare('UPDATE users SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE id = ?').run(newHash, ctx.now(), ctx.now(), row.id);
    if (body.signOutOthers !== false) revokeOtherDevices(ctx, row.id, hash);
    res.json({ ok: true });
  }));

  // Owner only: go without a password (this computer or the home network signs in automatically).
  r.delete(AUTH_ROUTES.password, h(async (req, res) => {
    const user = currentUser(res);
    const row = getUser(ctx.db, user.id);
    if (!row) throw notFound();
    if (!isOwner(ctx.db, row.id)) throw new HttpError(403, 'owner_only', 'Only the owner of this site can do that.');
    if (!row.password_hash) throw new HttpError(409, 'no_password', 'You don’t have a password.');
    const body = (req.body ?? {}) as Partial<RemovePasswordRequest>;
    await checkCurrentPassword(row.id, row.password_hash, body.currentPassword);
    try {
      assertOwnerCanSignIn(ctx, signInMode(ctx), { ...row, password_hash: null });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      throw new HttpError(409, 'would_lock_out', 'Sign-in is set to “Always”, and you have no other way to sign in, so you’d be locked out. Change when to ask for sign-in under People & access first.');
    }
    ctx.db.prepare('UPDATE users SET password_hash = NULL, password_updated_at = ?, updated_at = ? WHERE id = ?').run(ctx.now(), ctx.now(), row.id);
    res.json({ ok: true });
  }));

  return r;
}
