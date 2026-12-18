// OWNER: S02 auth. Frozen exports: rowToUser, findOrCreateUserByEmail, getUser.
import type { DB } from '../db/index';
import type { User } from '../../shared/types';
import { newId } from '../lib/ids';

export interface UserRow {
  id: string; email: string; display_name: string | null; avatar_url: string | null;
  google_sub: string | null; prefs_json: string; onboarded: number; welcomed: number;
  openai_key: string | null; created_at: number; updated_at: number;
  /** Migration 002. The first account is the owner (DB trigger); everyone else is a member. */
  role: 'owner' | 'member';
  /** scrypt$N$r$p$salt$hash, or null for an account without a password. */
  password_hash: string | null;
  password_updated_at: number | null;
}

export function rowToUser(r: UserRow): User {
  return { id: r.id, email: r.email, displayName: r.display_name, avatarUrl: r.avatar_url, createdAt: r.created_at };
}

export function getUser(db: DB, id: string): UserRow | null {
  return (db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
}

/** Look up a user by email (normalized: trimmed, lower-cased). */
export function findUserByEmail(db: DB, email: string): UserRow | null {
  return (db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as UserRow | undefined) ?? null;
}

export function findOrCreateUserByEmail(db: DB, email: string, now: number, extra: { name?: string | null; avatarUrl?: string | null } = {}): UserRow {
  const norm = email.trim().toLowerCase();
  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(norm) as UserRow | undefined;
  if (existing) return existing;
  const id = newId();
  db.prepare(
    'INSERT INTO users (id, email, display_name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, norm, extra.name ?? null, extra.avatarUrl ?? null, now, now);
  return getUser(db, id)!;
}
