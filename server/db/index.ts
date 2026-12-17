// OWNER: S01 server-core. Exports are a frozen contract used by every server slice.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type DB = DatabaseSync;

const here = dirname(fileURLToPath(import.meta.url));

/** Default location of numbered migration files (NNN_name.sql). */
export const MIGRATIONS_DIR = join(here, 'migrations');
const SCHEMA_FILE = join(here, 'schema.sql');
const MIGRATION_RE = /^(\d{3,})_[A-Za-z0-9_-]+\.sql$/;

export interface MigrateOptions {
  /** Override the migrations directory (tests). */
  migrationsDir?: string;
  /** Timestamp source for schema_migrations.applied_at. */
  now?: () => number;
}

/** Open (or create) a database and apply schema + migrations. ':memory:' allowed. */
export function openDb(path: string, opts: MigrateOptions = {}): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets readers proceed during a write; NORMAL is durable across app crashes in WAL mode.
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;',
  );
  migrate(db, opts);
  return db;
}

/** Names of the migration files in `dir`, in the order they apply. Rejects badly named .sql files. */
export function listMigrations(dir: string = MIGRATIONS_DIR): string[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  for (const f of files) {
    if (!MIGRATION_RE.test(f)) throw new Error(`Migration file "${f}" must be named NNN_name.sql`);
  }
  const num = (f: string) => Number(MIGRATION_RE.exec(f)![1]);
  const sorted = files.sort((a, b) => num(a) - num(b) || a.localeCompare(b));
  for (let i = 1; i < sorted.length; i++) {
    if (num(sorted[i]) === num(sorted[i - 1])) throw new Error(`Two migrations share number ${num(sorted[i])}: ${sorted[i - 1]}, ${sorted[i]}`);
  }
  return sorted;
}

/**
 * schema.sql is idempotent (IF NOT EXISTS) and runs every start. Numbered files in migrations/
 * run once each, in numeric order, each inside its own transaction, and are recorded in
 * schema_migrations. A failing migration rolls back and stops startup.
 */
export function migrate(db: DB, opts: MigrateOptions = {}): string[] {
  const now = opts.now ?? Date.now;
  db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(
    (db.prepare('SELECT name FROM schema_migrations').all() as { name: string }[]).map((r) => r.name),
  );
  const applied: string[] = [];
  const dir = opts.migrationsDir ?? MIGRATIONS_DIR;
  for (const f of listMigrations(dir)) {
    if (done.has(f)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(readFileSync(join(dir, f), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(f, now());
      db.exec('COMMIT');
      applied.push(f);
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`, { cause: e });
    }
  }
  return applied;
}

let savepointSeq = 0;

/**
 * Run fn inside a transaction (synchronous; node:sqlite is sync). Nested calls use a SAVEPOINT,
 * so an inner failure rolls back only the inner work and rethrows.
 * fn must not await: everything happens before tx returns.
 */
export function tx<T>(db: DB, fn: () => T): T {
  if (db.isTransaction) {
    const sp = `sp_${++savepointSeq}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

export const bool = (v: unknown): boolean => v === 1 || v === true || v === 1n;
export const parseJson = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string') return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
