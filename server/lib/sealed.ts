// OWNER: Slice 0 (coordinator). Sealed secret store: AES-256-GCM with a per-install key.
//
// Key: SEALING_KEY (base64 of 32 bytes) when set, else DATA_DIR/.sealing-key, created once
// (dir 0700, file 0600) and cached per data dir. Back the key file up with app.sqlite:
// without it, sealed values can't be read (unseal throws SealedError; callers fail closed).
//
// Format: v1.<iv b64url, 12 bytes>.<tag b64url, 16 bytes>.<ciphertext b64url>
// AAD binds a value to its slot, so a sealed value copied to another row won't open:
//   instance:google_client_secret, client:<connectorId>, connection:<id>, flow:<state>
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';

export type SealingConfig = Pick<Config, 'dataDir'> & { sealingKey?: string | null };

/** A sealed value could not be opened (tampered, wrong AAD, wrong key) or the key is unusable. */
export class SealedError extends Error {}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';
export const SEALING_KEY_FILE = '.sealing-key';

const cache = new Map<string, Buffer>();

function decodeKey(text: string, where: string): Buffer {
  const t = text.trim();
  const key = /^[A-Za-z0-9+/_-]+={0,2}$/.test(t) ? Buffer.from(t, 'base64') : Buffer.alloc(0);
  if (key.length !== KEY_BYTES) {
    throw new SealedError(`${where} must be base64 of exactly ${KEY_BYTES} bytes.`);
  }
  return key;
}

/** The sealing key for this install (cached). Creates DATA_DIR/.sealing-key on first use. */
export function loadSealingKey(cfg: SealingConfig): Buffer {
  if (cfg.sealingKey) {
    const id = `env:${cfg.sealingKey}`;
    let key = cache.get(id);
    if (!key) {
      key = decodeKey(cfg.sealingKey, 'SEALING_KEY');
      cache.set(id, key);
    }
    return key;
  }
  const id = `dir:${cfg.dataDir}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const file = join(cfg.dataDir, SEALING_KEY_FILE);
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  let key: Buffer;
  try {
    const fresh = randomBytes(KEY_BYTES);
    writeFileSync(file, fresh.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
    key = fresh;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    key = decodeKey(readFileSync(file, 'utf8'), file);
  }
  cache.set(id, key);
  return key;
}

/** Forget cached keys (tests, or after the key file changed on disk). */
export function clearSealingKeyCache(): void {
  cache.clear();
}

export function seal(cfg: SealingConfig, plaintext: string, aad: string): string {
  const key = loadSealingKey(cfg);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

/** Opens a sealed value. Throws SealedError on tamper, wrong AAD or wrong key. */
export function unseal(cfg: SealingConfig, sealed: string, aad: string): string {
  const parts = typeof sealed === 'string' ? sealed.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SealedError('Not a sealed value.');
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ct = Buffer.from(parts[3], 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SealedError('Not a sealed value.');
  const key = loadSealingKey(cfg);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw new SealedError('The sealed value could not be opened (wrong key, wrong slot, or tampered).');
  }
}

export function sealJson(cfg: SealingConfig, value: unknown, aad: string): string {
  return seal(cfg, JSON.stringify(value), aad);
}

export function unsealJson<T = unknown>(cfg: SealingConfig, sealed: string, aad: string): T {
  const text = unseal(cfg, sealed, aad);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SealedError('The sealed value is not JSON.');
  }
}
