// OWNER: S01 server-core.
import { randomBytes, randomUUID, createHash } from 'node:crypto';

export const newId = (): string => randomUUID();
/** URL-safe random token, `bytes` of entropy. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
/** Accept client-generated ids: uuid-ish, 8..64 chars of [A-Za-z0-9_-]. */
export const isValidId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(s);
