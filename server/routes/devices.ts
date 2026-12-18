// OWNER: Slice A (auth server). Signed in: /api/devices*, /api/account/pairing-code, /api/account/password.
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
import {
  AUTH_ROUTES, LOGIN_LOCK_MS, LOGIN_MAX_FAILURES, RECENT_SIGNIN_MS,
  type DevicePatch, type DevicesResponse, type PairingCodeResponse, type SetPasswordRequest,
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

  r.put(AUTH_ROUTES.password, h(async (req, res) => {
    const user = currentUser(res);
    const row = getUser(ctx.db, user.id);
    if (!row) throw notFound();
    const body = (req.body ?? {}) as Partial<SetPasswordRequest>;
    if (body.signOutOthers !== undefined && typeof body.signOutOthers !== 'boolean') throw badRequest('signOutOthers must be true or false.');
    const hash = currentSessionHash(req);
    if (row.password_hash) {
      const key = `pwchange:${row.id}`;
      const s = currentPw.check(key);
      if (s.locked) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait a few minutes and try again.', { retryAfterMs: s.retryAfterMs });
      const given = readPasswordInput(body.currentPassword);
      if (!given || !(await verifyPassword(given, row.password_hash))) {
        const after = currentPw.fail(key);
        if (after.locked) throw new HttpError(429, 'locked', 'Too many wrong tries. Wait a few minutes and try again.', { retryAfterMs: after.retryAfterMs });
        throw new HttpError(403, 'wrong_password', 'Your current password is not right.');
      }
      currentPw.succeed(key);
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

  return r;
}
