// OWNER: S01 server-core. Schema, migrations, transactions, scoping and housekeeping.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, listMigrations, tx, bool, parseJson, MIGRATIONS_DIR, type DB } from '../../server/db/index';
import { pruneExpired, startMaintenance } from '../../server/db/maintenance';

let dir: string;
const open: DB[] = [];
const track = (db: DB) => { open.push(db); return db; };

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nb-db-')); });
afterEach(() => {
  for (const db of open.splice(0)) { try { db.close(); } catch { /* closed */ } }
  rmSync(dir, { recursive: true, force: true });
});

type Col = { name: string };
type Fk = { table: string; from: string; to: string; on_delete: string };

const tables = (db: DB): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((r) => r.name);
const columns = (db: DB, t: string): string[] => (db.prepare(`PRAGMA table_info("${t}")`).all() as Col[]).map((c) => c.name);
const fks = (db: DB, t: string): Fk[] => db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as Fk[];

const EXPECTED_TABLES = [
  'users', 'sessions', 'magic_links', 'oauth_states', 'folders', 'notes', 'notes_fts', 'thoughts',
  'thought_messages', 'chat_messages', 'personas', 'persona_versions', 'memories', 'shares', 'assets',
  'usage_events', 'schema_migrations',
  'instance_settings', 'invites', 'pairing_codes', 'connector_clients', 'connector_servers',
  'connector_connections', 'connector_oauth_flows', 'chat_tool_calls', 'chat_pending_turns',
];

describe('openDb', () => {
  it('creates every table, with foreign keys on and WAL for files', () => {
    const db = track(openDb(join(dir, 'nested', 'app.sqlite')));
    const names = tables(db);
    for (const t of EXPECTED_TABLES) expect(names).toContain(t);
    expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
  });

  it('works in memory', () => {
    const db = track(openDb(':memory:'));
    expect(tables(db)).toContain('notes');
  });

  it('applies the shipped migrations once, in order', () => {
    const db = track(openDb(join(dir, 'a.sqlite')));
    const shipped = listMigrations(MIGRATIONS_DIR);
    expect(shipped.length).toBeGreaterThan(0);
    const rows = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all() as { name: string }[];
    expect(rows.map((r) => r.name).sort()).toEqual([...shipped].sort());
  });
});

describe('migrate', () => {
  it('is idempotent on an existing database (and survives reopening)', () => {
    const path = join(dir, 'app.sqlite');
    const db1 = openDb(path);
    db1.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('u1', 'a@example.com', 1, 1)").run();
    expect(migrate(db1)).toEqual([]);
    expect(migrate(db1)).toEqual([]);
    db1.close();
    const db2 = track(openDb(path));
    expect(migrate(db2)).toEqual([]);
    expect((db2.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n).toBe(1);
    const counts = db2.prepare('SELECT name, count(*) AS n FROM schema_migrations GROUP BY name').all() as { n: number }[];
    for (const c of counts) expect(c.n).toBe(1);
  });

  it('runs each migration file exactly once, and only new ones later', () => {
    const mdir = join(dir, 'migrations');
    mkdirSync(mdir);
    writeFileSync(join(mdir, '001_widgets.sql'), 'CREATE TABLE widgets (id INTEGER PRIMARY KEY, label TEXT);');
    writeFileSync(join(mdir, '002_seed.sql'), "INSERT INTO widgets (label) VALUES ('first');");
    const db = track(openDb(':memory:', { migrationsDir: mdir, now: () => 42 }));
    const count = () => (db.prepare('SELECT count(*) AS n FROM widgets').get() as { n: number }).n;
    expect(count()).toBe(1);
    expect(migrate(db, { migrationsDir: mdir })).toEqual([]);
    expect(migrate(db, { migrationsDir: mdir })).toEqual([]);
    expect(count()).toBe(1); // the INSERT did not run again

    writeFileSync(join(mdir, '003_more.sql'), "INSERT INTO widgets (label) VALUES ('second');");
    expect(migrate(db, { migrationsDir: mdir })).toEqual(['003_more.sql']);
    expect(count()).toBe(2);
    const applied = db.prepare('SELECT name, applied_at FROM schema_migrations ORDER BY name').all() as { name: string; applied_at: number }[];
    expect(applied.map((r) => r.name)).toEqual(['001_widgets.sql', '002_seed.sql', '003_more.sql']);
    expect(applied[0].applied_at).toBe(42);
  });

  it('orders migrations by number, not by string', () => {
    const mdir = join(dir, 'm');
    mkdirSync(mdir);
    writeFileSync(join(mdir, '0999_last.sql'), "INSERT INTO log (v) VALUES ('999');");
    writeFileSync(join(mdir, '100_first.sql'), "CREATE TABLE log (v TEXT); INSERT INTO log (v) VALUES ('100');");
    writeFileSync(join(mdir, 'notes.txt'), 'ignored');
    expect(listMigrations(mdir)).toEqual(['100_first.sql', '0999_last.sql']);
    const db = track(openDb(':memory:', { migrationsDir: mdir }));
    expect((db.prepare('SELECT v FROM log ORDER BY rowid').all() as { v: string }[]).map((r) => r.v)).toEqual(['100', '999']);
  });

  it('rolls back a failing migration, records nothing and stops', () => {
    const mdir = join(dir, 'bad');
    mkdirSync(mdir);
    writeFileSync(join(mdir, '001_ok.sql'), 'CREATE TABLE ok (id INTEGER);');
    writeFileSync(join(mdir, '002_broken.sql'), 'CREATE TABLE half (id INTEGER); INSERT INTO nope VALUES (1);');
    writeFileSync(join(mdir, '003_after.sql'), 'CREATE TABLE after3 (id INTEGER);');
    const db = track(openDb(':memory:', { migrationsDir: join(dir, 'empty-does-not-exist') }));
    expect(() => migrate(db, { migrationsDir: mdir })).toThrow(/002_broken\.sql/);
    const names = tables(db);
    expect(names).toContain('ok');
    expect(names).not.toContain('half'); // rolled back with its migration
    expect(names).not.toContain('after3'); // later migrations never ran
    expect(db.isTransaction).toBe(false);
    const done = (db.prepare('SELECT name FROM schema_migrations').all() as { name: string }[]).map((r) => r.name);
    expect(done).toEqual(['001_ok.sql']);
    // Fix the file: the next start applies it and the rest.
    writeFileSync(join(mdir, '002_broken.sql'), 'CREATE TABLE half (id INTEGER);');
    expect(migrate(db, { migrationsDir: mdir })).toEqual(['002_broken.sql', '003_after.sql']);
  });

  it('rejects badly named or duplicate-numbered migration files', () => {
    const a = join(dir, 'a');
    mkdirSync(a);
    writeFileSync(join(a, 'add-things.sql'), 'SELECT 1;');
    expect(() => listMigrations(a)).toThrow(/NNN_name\.sql/);
    const b = join(dir, 'b');
    mkdirSync(b);
    writeFileSync(join(b, '004_one.sql'), 'SELECT 1;');
    writeFileSync(join(b, '004_two.sql'), 'SELECT 1;');
    expect(() => listMigrations(b)).toThrow(/share number 4/);
  });

  it('treats a missing migrations directory as none', () => {
    expect(listMigrations(join(dir, 'missing'))).toEqual([]);
  });
});

describe('user scoping (every table with user data is reachable from a user)', () => {
  // Tables that hold no per-user data, with the reason.
  const SYSTEM: Record<string, string> = {
    users: 'the account itself',
    magic_links: 'pre-account sign-in tokens, keyed by email',
    oauth_states: 'pre-account OAuth state, single use',
    schema_migrations: 'bookkeeping',
    instance_settings: 'instance-wide settings (no user data)',
  };

  it('every table has user_id, is owned through personas.owner_id, or hangs off notes/personas', () => {
    const db = track(openDb(':memory:'));
    const all = tables(db);
    // FTS5 shadow tables (notes_fts_data, …) belong to notes_fts.
    const virtualShadows = all.filter((t) => /^notes_fts_/.test(t));
    const problems: string[] = [];
    const ownedVia = new Map<string, string>();

    for (const t of all) {
      if (SYSTEM[t] || virtualShadows.includes(t)) continue;
      const cols = columns(db, t);
      if (cols.includes('user_id')) { ownedVia.set(t, 'user_id'); continue; }
      if (t === 'personas' && cols.includes('owner_id')) { ownedVia.set(t, 'owner_id (NULL = built-in)'); continue; }
      const parent = fks(db, t).find((f) => f.table === 'notes' || f.table === 'personas');
      if (parent) { ownedVia.set(t, `${parent.from} → ${parent.table}.${parent.to}`); continue; }
      problems.push(t);
    }
    expect(problems, `tables with no path to a user: ${problems.join(', ')}`).toEqual([]);
    expect(ownedVia.get('notes')).toBe('user_id');
    expect(ownedVia.get('notes_fts')).toBe('user_id');
    expect(ownedVia.get('persona_versions')).toMatch(/personas/);
  });

  it('every user_id column cascades on account deletion (except the FTS index, cleared with its note)', () => {
    const db = track(openDb(':memory:'));
    const bad: string[] = [];
    for (const t of tables(db)) {
      if (!columns(db, t).includes('user_id') || t === 'notes_fts') continue;
      const fk = fks(db, t).find((f) => f.from === 'user_id');
      if (!fk || fk.table !== 'users' || fk.on_delete !== 'CASCADE') bad.push(t);
    }
    expect(bad).toEqual([]);
    const owner = fks(db, 'personas').find((f) => f.from === 'owner_id');
    expect(owner?.on_delete).toBe('CASCADE');
  });

  it('deleting a user removes all of their rows and leaves other users alone', () => {
    const db = track(openDb(':memory:'));
    const seed = (u: string) => {
      db.prepare('INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, 1, 1)').run(u, `${u}@example.com`);
      db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, 1, 9e15, 1)').run(`s-${u}`, u);
      db.prepare('INSERT INTO folders (id, user_id, name, created_at) VALUES (?, ?, ?, 1)').run(`f-${u}`, u, 'Ideas');
      db.prepare('INSERT INTO notes (id, user_id, folder_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run(`n-${u}`, u, `f-${u}`);
      db.prepare("INSERT INTO thoughts (id, user_id, note_id, kind, origin, quote, created_at, updated_at) VALUES (?, ?, ?, 'question', 'read', 'q', 1, 1)").run(`t-${u}`, u, `n-${u}`);
      db.prepare("INSERT INTO thought_messages (id, thought_id, user_id, author, text, created_at) VALUES (?, ?, ?, 'ai', 'hi', 1)").run(`tm-${u}`, `t-${u}`, u);
      db.prepare("INSERT INTO chat_messages (id, note_id, user_id, author, created_at) VALUES (?, ?, ?, 'user', 1)").run(`c-${u}`, `n-${u}`, u);
      db.prepare('INSERT INTO personas (id, owner_id, created_at) VALUES (?, ?, 1)').run(`p-${u}`, u);
      db.prepare("INSERT INTO persona_versions (id, persona_id, version, name, created_at) VALUES (?, ?, 1, 'Mine', 1)").run(`pv-${u}`, `p-${u}`);
      db.prepare("INSERT INTO memories (id, user_id, text, source, created_at, updated_at) VALUES (?, ?, 'x', 'user', 1, 1)").run(`m-${u}`, u);
      db.prepare('INSERT INTO shares (token, note_id, user_id, created_at) VALUES (?, ?, ?, 1)').run(`sh-${u}`, `n-${u}`, u);
      db.prepare("INSERT INTO assets (id, user_id, note_id, mime, bytes, sha256, storage_path, created_at) VALUES (?, ?, ?, 'image/png', 1, 'h', 'p', 1)").run(`a-${u}`, u, `n-${u}`);
      db.prepare("INSERT INTO usage_events (id, user_id, task, counted, created_at) VALUES (?, ?, 'read', 1, 1)").run(`ue-${u}`, u);
    };
    seed('alice');
    seed('bob');
    const scoped = ['sessions', 'folders', 'notes', 'thoughts', 'thought_messages', 'chat_messages', 'memories', 'shares', 'assets', 'usage_events'];
    db.prepare("DELETE FROM users WHERE id = 'alice'").run();
    for (const t of scoped) {
      expect((db.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = 'alice'`).get() as { n: number }).n, t).toBe(0);
      expect((db.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = 'bob'`).get() as { n: number }).n, t).toBe(1);
    }
    expect((db.prepare("SELECT count(*) AS n FROM personas WHERE owner_id = 'alice'").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT count(*) AS n FROM persona_versions WHERE persona_id = 'p-alice'").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT count(*) AS n FROM persona_versions WHERE persona_id = 'p-bob'").get() as { n: number }).n).toBe(1);
  });
});

describe('tx', () => {
  let db: DB;
  beforeEach(() => {
    db = track(openDb(':memory:'));
    db.exec('CREATE TABLE t (v TEXT)');
  });
  const values = () => (db.prepare('SELECT v FROM t ORDER BY rowid').all() as { v: string }[]).map((r) => r.v);

  it('commits and returns the value', () => {
    expect(tx(db, () => { db.prepare("INSERT INTO t VALUES ('a')").run(); return 7; })).toBe(7);
    expect(values()).toEqual(['a']);
    expect(db.isTransaction).toBe(false);
  });

  it('rolls back everything on throw and rethrows', () => {
    expect(() => tx(db, () => { db.prepare("INSERT INTO t VALUES ('a')").run(); throw new Error('boom'); })).toThrow('boom');
    expect(values()).toEqual([]);
    expect(db.isTransaction).toBe(false);
  });

  it('nests with savepoints: an inner failure undoes only the inner work', () => {
    tx(db, () => {
      db.prepare("INSERT INTO t VALUES ('outer')").run();
      expect(() => tx(db, () => { db.prepare("INSERT INTO t VALUES ('inner')").run(); throw new Error('inner'); })).toThrow('inner');
      tx(db, () => { db.prepare("INSERT INTO t VALUES ('inner2')").run(); });
    });
    expect(values()).toEqual(['outer', 'inner2']);
  });
});

describe('helpers', () => {
  it('bool reads SQLite booleans', () => {
    expect(bool(1)).toBe(true);
    expect(bool(1n)).toBe(true);
    expect(bool(true)).toBe(true);
    expect(bool(0)).toBe(false);
    expect(bool(null)).toBe(false);
    expect(bool('1')).toBe(false);
  });
  it('parseJson falls back on bad input', () => {
    expect(parseJson('{"a":1}', {})).toEqual({ a: 1 });
    expect(parseJson('nope', [1])).toEqual([1]);
    expect(parseJson(null, 'x')).toBe('x');
  });
});

describe('maintenance', () => {
  it('prunes expired sessions, and sign-in tokens a day after expiry', () => {
    const db = track(openDb(':memory:'));
    const now = 10 * 86_400_000;
    const day = 86_400_000;
    db.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('u', 'u@example.com', 1, 1)").run();
    const sess = db.prepare("INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, 'u', 1, ?, 1)");
    sess.run('dead', now - 1);
    sess.run('live', now + day);
    const ml = db.prepare("INSERT INTO magic_links (token_hash, email, created_at, expires_at) VALUES (?, 'u@example.com', 1, ?)");
    ml.run('old', now - 2 * day);
    ml.run('recent', now - 60_000);
    ml.run('fresh', now + 60_000);
    const os = db.prepare("INSERT INTO oauth_states (state, code_verifier, created_at, expires_at) VALUES (?, 'v', 1, ?)");
    os.run('old', now - 2 * day);
    os.run('fresh', now + 60_000);

    expect(pruneExpired(db, now)).toEqual({ sessions: 1, magicLinks: 1, oauthStates: 1 });
    expect((db.prepare('SELECT id_hash FROM sessions').all() as { id_hash: string }[]).map((r) => r.id_hash)).toEqual(['live']);
    expect((db.prepare('SELECT token_hash FROM magic_links ORDER BY token_hash').all() as { token_hash: string }[]).map((r) => r.token_hash)).toEqual(['fresh', 'recent']);
    expect(pruneExpired(db, now)).toEqual({ sessions: 0, magicLinks: 0, oauthStates: 0 });
  });

  it('startMaintenance prunes at once and stops cleanly', () => {
    const db = track(openDb(':memory:'));
    db.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('u', 'u@example.com', 1, 1)").run();
    db.prepare("INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at) VALUES ('dead', 'u', 1, 5, 1)").run();
    const stop = startMaintenance(db, { now: () => 1000, everyMs: 60_000 });
    expect((db.prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n).toBe(0);
    stop();
  });
});
