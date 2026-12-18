// OWNER: Slice A (auth server). Instance-wide settings (no per-user data), one row per key.
// Keys in use: signups ('open' | 'invite'), sign_in_mode ('always' | 'home' | 'never'),
// google_client_id, google_client_secret (sealed).
import type { DB } from '../db/index';

export function getInstanceSetting(db: DB, key: string): string | null {
  const row = db.prepare('SELECT value FROM instance_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setInstanceSetting(db: DB, key: string, value: string, now: number): void {
  db.prepare(
    'INSERT INTO instance_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).run(key, value, now);
}

export function deleteInstanceSetting(db: DB, key: string): void {
  db.prepare('DELETE FROM instance_settings WHERE key = ?').run(key);
}
