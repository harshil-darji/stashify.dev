// OWNER: Slice A (auth server). Password hashing with scrypt; only the hash is ever stored.
//   stored format: scrypt$<log2 N>$<r>$<p>$<salt b64url>$<hash b64url>
// verifyPassword parses the parameters from the stored value, so they can be raised later
// without breaking existing hashes. Comparisons use timingSafeEqual.
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../lib/http';
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from '../../shared/auth';

const LOG_N = 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const SALT_BYTES = 16;
const MAXMEM = 64 * 1024 * 1024;

/**
 * A well-formed hash nothing can match (zero salt, zero hash). Verify against it when there is
 * no account or no password, so a miss costs the same time as a wrong password.
 */
export const DUMMY_HASH = `scrypt$${LOG_N}$${R}$${P}$${Buffer.alloc(SALT_BYTES).toString('base64url')}$${Buffer.alloc(KEYLEN).toString('base64url')}`;

function derive(password: string, salt: Buffer, logN: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keylen, { N: 2 ** logN, r, p, maxmem: MAXMEM }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, LOG_N, R, P, KEYLEN);
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** True when `password` matches `stored`. A malformed stored value never matches. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    // Still spend the time, so a broken row looks like any other miss.
    await derive(password, Buffer.alloc(SALT_BYTES), LOG_N, R, P, KEYLEN);
    return false;
  }
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64url');
  const want = Buffer.from(parts[5], 'base64url');
  // Bounds keep a tampered row from asking for absurd work or memory.
  if (![logN, r, p].every(Number.isInteger) || logN < 10 || logN > 17 || r < 1 || r > 16 || p < 1 || p > 4
    || salt.length < 8 || want.length < 32 || want.length > 128) {
    await derive(password, Buffer.alloc(SALT_BYTES), LOG_N, R, P, KEYLEN);
    return false;
  }
  const got = await derive(password, salt, logN, r, p, want.length);
  return timingSafeEqual(got, want);
}

/** The reason a new password is refused, or null when it is acceptable. */
export function passwordProblem(password: unknown, email?: string | null): string | null {
  if (typeof password !== 'string') return 'Enter a password.';
  const len = [...password].length;
  if (len < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (len > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (!password.trim()) return 'A password can’t be only spaces.';
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return 'Don’t use your email address as your password.';
  return null;
}

/** Returns the password, or throws 400 weak_password naming the problem. */
export function validatePassword(password: unknown, email?: string | null): string {
  const problem = passwordProblem(password, email);
  if (problem) throw new HttpError(400, 'weak_password', problem);
  return password as string;
}

/** A password as typed at sign-in: any string up to the maximum (no strength rules). */
export function readPasswordInput(password: unknown): string | null {
  if (typeof password !== 'string' || !password || password.length > PASSWORD_MAX_LENGTH * 4) return null;
  return password;
}
