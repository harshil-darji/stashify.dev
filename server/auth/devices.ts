// OWNER: Slice A (auth server). Sessions seen as devices: list, rename, revoke.
// A device's public id is sessions.device_id; the token hash never leaves the server. Rows from
// before migration 002 without a device_id fall back to the first 24 chars of the hash.
import type { Ctx } from '../lib/http';
import type { Device, SignInMethod } from '../../shared/auth';

const DEVICE_ID_SQL = 'COALESCE(device_id, substr(id_hash, 1, 24))';
const METHODS: readonly SignInMethod[] = ['setup', 'password', 'magic', 'google', 'pairing', 'dev', 'invite'];

interface SessionRow {
  id_hash: string; device_id: string; device_name: string | null; method: string | null;
  user_agent: string | null; created_at: number; last_seen_at: number; expires_at: number;
}

/** A short human name for a User-Agent, e.g. "Firefox on macOS". */
export function describeUserAgent(ua: string | null | undefined): string {
  if (!ua) return 'Unknown device';
  const s = ua.slice(0, 400);
  let browser: string | null = null;
  if (/\bEdg(?:e|A|iOS)?\//.test(s)) browser = 'Edge';
  else if (/\bOPR\/|\bOpera\b/.test(s)) browser = 'Opera';
  else if (/\bSamsungBrowser\//.test(s)) browser = 'Samsung Internet';
  else if (/\bFirefox\/|\bFxiOS\//.test(s)) browser = 'Firefox';
  else if (/\bCriOS\/|\bChrome\/|\bChromium\//.test(s)) browser = 'Chrome';
  else if (/\bSafari\//.test(s) && /\bVersion\//.test(s)) browser = 'Safari';
  else if (/^curl\//i.test(s)) browser = 'curl';
  else if (/\bnode\b|undici/i.test(s)) browser = 'Node.js';
  let os: string | null = null;
  if (/\biPad\b/.test(s)) os = 'iPad';
  else if (/\biPhone\b|\biPod\b/.test(s)) os = 'iPhone';
  else if (/\bAndroid\b/.test(s)) os = 'Android';
  else if (/\bCrOS\b/.test(s)) os = 'ChromeOS';
  else if (/\bWindows\b/.test(s)) os = 'Windows';
  else if (/\bMac OS X\b|\bMacintosh\b/.test(s)) os = 'macOS';
  else if (/\bLinux\b/.test(s)) os = 'Linux';
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? 'Unknown device';
}

function toDevice(r: SessionRow, currentHash: string | null): Device {
  const method = METHODS.includes(r.method as SignInMethod) ? (r.method as SignInMethod) : null;
  return {
    id: r.device_id,
    name: r.device_name || describeUserAgent(r.user_agent),
    method,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    expiresAt: r.expires_at,
    current: r.id_hash === currentHash,
  };
}

const SELECT = `SELECT id_hash, ${DEVICE_ID_SQL} AS device_id, device_name, method, user_agent, created_at, last_seen_at, expires_at FROM sessions`;

/** The user's live sessions: the current one first, then by last use. */
export function listDevices(ctx: Ctx, userId: string, currentHash: string | null): Device[] {
  const rows = ctx.db.prepare(`${SELECT} WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC, created_at DESC`).all(userId, ctx.now()) as unknown as SessionRow[];
  const devices = rows.map((r) => toDevice(r, currentHash));
  return [...devices.filter((d) => d.current), ...devices.filter((d) => !d.current)];
}

function findRow(ctx: Ctx, userId: string, deviceId: string): SessionRow | null {
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) return null;
  return (ctx.db.prepare(`${SELECT} WHERE user_id = ? AND ${DEVICE_ID_SQL} = ? AND expires_at > ?`).get(userId, deviceId, ctx.now()) as SessionRow | undefined) ?? null;
}

/** Rename one of the user's devices. Null when it isn't theirs (or is gone). */
export function renameDevice(ctx: Ctx, userId: string, deviceId: string, name: string, currentHash: string | null): Device | null {
  const row = findRow(ctx, userId, deviceId);
  if (!row) return null;
  ctx.db.prepare('UPDATE sessions SET device_name = ? WHERE id_hash = ?').run(name, row.id_hash);
  return toDevice({ ...row, device_name: name }, currentHash);
}

/** Sign one device out. `found` is false when it isn't the user's; `current` says it was this request's. */
export function revokeDevice(ctx: Ctx, userId: string, deviceId: string, currentHash: string | null): { found: boolean; current: boolean } {
  const row = findRow(ctx, userId, deviceId);
  if (!row) return { found: false, current: false };
  ctx.db.prepare('DELETE FROM sessions WHERE id_hash = ? AND user_id = ?').run(row.id_hash, userId);
  return { found: true, current: row.id_hash === currentHash };
}

/** Sign out every session of the user except `keepHash`. Returns how many went. */
export function revokeOtherDevices(ctx: Ctx, userId: string, keepHash: string | null): number {
  const res = keepHash
    ? ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?').run(userId, keepHash)
    : ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return Number(res.changes);
}
