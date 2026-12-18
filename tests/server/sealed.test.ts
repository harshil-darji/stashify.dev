import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  seal, unseal, sealJson, unsealJson, loadSealingKey, clearSealingKeyCache, SealedError, SEALING_KEY_FILE,
} from '../../server/lib/sealed';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'nb-seal-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  clearSealingKeyCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('sealed store', () => {
  it('round-trips text and JSON', () => {
    const cfg = { dataDir: tmp() };
    const s = seal(cfg, 'top secret', 'connection:c1');
    expect(s).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(s).not.toContain('top secret');
    expect(unseal(cfg, s, 'connection:c1')).toBe('top secret');
    const j = sealJson(cfg, { a: 1, b: ['x'] }, 'flow:st');
    expect(unsealJson(cfg, j, 'flow:st')).toEqual({ a: 1, b: ['x'] });
    // Fresh IV each time.
    expect(seal(cfg, 'same', 'x')).not.toBe(seal(cfg, 'same', 'x'));
  });

  it('fails on tamper', () => {
    const cfg = { dataDir: tmp() };
    const s = seal(cfg, 'hello world', 'client:linear');
    const [v, iv, tag, ct] = s.split('.');
    const buf = Buffer.from(ct, 'base64url');
    buf[0] ^= 1;
    expect(() => unseal(cfg, [v, iv, tag, buf.toString('base64url')].join('.'), 'client:linear')).toThrow(SealedError);
    const t = Buffer.from(tag, 'base64url');
    t[0] ^= 1;
    expect(() => unseal(cfg, [v, iv, t.toString('base64url'), ct].join('.'), 'client:linear')).toThrow(SealedError);
    expect(() => unseal(cfg, 'garbage', 'client:linear')).toThrow(SealedError);
    expect(() => unseal(cfg, `v2.${iv}.${tag}.${ct}`, 'client:linear')).toThrow(SealedError);
  });

  it('fails when the AAD is swapped', () => {
    const cfg = { dataDir: tmp() };
    const s = seal(cfg, 'tok', 'connection:a');
    expect(() => unseal(cfg, s, 'connection:b')).toThrow(SealedError);
    expect(() => unseal(cfg, s, 'instance:google_client_secret')).toThrow(SealedError);
  });

  it('writes the key file with mode 0600 (dir 0700)', () => {
    const dataDir = join(tmp(), 'data');
    loadSealingKey({ dataDir });
    const file = join(dataDir, SEALING_KEY_FILE);
    expect(existsSync(file)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    }
  });

  it('keeps the same key across reloads', () => {
    const dataDir = tmp();
    const s = seal({ dataDir }, 'persist me', 'connection:z');
    const k1 = loadSealingKey({ dataDir });
    clearSealingKeyCache();
    const k2 = loadSealingKey({ dataDir });
    expect(k2.equals(k1)).toBe(true);
    expect(unseal({ dataDir }, s, 'connection:z')).toBe('persist me');
  });

  it('fails loudly when the key file is lost but sealed data exists', () => {
    const dataDir = tmp();
    const s = seal({ dataDir }, 'old secret', 'connection:q');
    unlinkSync(join(dataDir, SEALING_KEY_FILE));
    clearSealingKeyCache();
    expect(() => unseal({ dataDir }, s, 'connection:q')).toThrow(SealedError);
  });

  it('uses SEALING_KEY when set and refuses keys that are not 32 bytes', () => {
    const key = randomBytes(32).toString('base64');
    const dataDir = tmp();
    const s = seal({ dataDir, sealingKey: key }, 'env keyed', 'connection:e');
    expect(existsSync(join(dataDir, SEALING_KEY_FILE))).toBe(false);
    expect(unseal({ dataDir: tmp(), sealingKey: key }, s, 'connection:e')).toBe('env keyed');
    expect(() => unseal({ dataDir }, s, 'connection:e')).toThrow(SealedError);
    expect(() => loadSealingKey({ dataDir, sealingKey: randomBytes(16).toString('base64') })).toThrow(SealedError);
    const bad = tmp();
    writeFileSync(join(bad, SEALING_KEY_FILE), 'short\n');
    expect(() => loadSealingKey({ dataDir: bad })).toThrow(SealedError);
  });
});
