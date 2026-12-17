// OWNER: S12 personas. Data access for versioned reviewer personas.
//
// Model: a `personas` row is the stable identity (owner, archived flag, pointer to the current
// version). Every edit inserts a new `persona_versions` row and moves the pointer; old versions
// are never changed or deleted, so a thread's `persona_version_id` always stays readable.
// Built-ins have owner_id NULL: everyone can read and duplicate them, nobody can change them.
import type { Ctx } from '../lib/http';
import { notFound, badRequest } from '../lib/http';
import { bool, tx } from '../db/index';
import { newId, isValidId } from '../lib/ids';
import type { Eagerness, ID, Persona, PersonaVersion } from '../../shared/types';
import { PERSONA_LIMITS } from '../../shared/types';
import type { PersonaInput } from '../../shared/api';
import { BUILTIN_PERSONAS, DEFAULT_PERSONA_KEY, builtinPersonaId } from './builtins';

/** Most personas (archived included) a single user may own. */
export const MAX_PERSONAS_PER_USER = 200;

interface PersonaRow {
  id: string;
  owner_id: string | null;
  builtin_key: string | null;
  current_version_id: string | null;
  archived: number;
  created_at: number;
}

interface VersionRow {
  id: string;
  persona_id: string;
  version: number;
  name: string;
  tagline: string;
  approach: string;
  eagerness: Eagerness;
  default_voice: string | null;
  created_at: number;
}

/** A clean, already-validated version body. */
export interface VersionFields {
  name: string;
  tagline: string;
  approach: string;
  eagerness: Eagerness;
  defaultVoice: string | null;
}

export const rowToVersion = (r: VersionRow): PersonaVersion => ({
  id: r.id,
  personaId: r.persona_id,
  version: Number(r.version),
  name: r.name,
  tagline: r.tagline,
  approach: r.approach,
  eagerness: r.eagerness,
  defaultVoice: r.default_voice ?? null,
  createdAt: Number(r.created_at),
});

const rowToPersona = (p: PersonaRow, v: VersionRow): Persona => ({
  id: p.id,
  ownerId: p.owner_id ?? null,
  builtin: p.owner_id === null,
  archived: bool(p.archived),
  current: rowToVersion(v),
});

// ---------- validation ----------

const EAGERNESS: readonly Eagerness[] = ['reserved', 'balanced', 'eager'];
const MAX_VOICE = 64;

/** Characters, not UTF-16 units, so the limit matches what the writer sees and what SQLite checks. */
const charCount = (s: string): number => [...s].length;

/**
 * Validate a PersonaInput body. Trims every field. Throws 400 with a calm, specific message.
 * Name is required; tagline and approach may be empty; eagerness defaults to balanced.
 */
export function parsePersonaInput(body: unknown): VersionFields {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send the reviewer as a JSON object.');
  const b = body as Partial<Record<keyof PersonaInput, unknown>>;
  const str = (v: unknown, field: string): string => {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') throw badRequest(`The ${field} must be text.`);
    return v.trim();
  };
  const name = str(b.name, 'name');
  const tagline = str(b.tagline, 'tagline');
  const approach = str(b.approach, 'approach');
  if (!name) throw badRequest('Give the reviewer a name.');
  if (charCount(name) > PERSONA_LIMITS.name) throw badRequest(`Keep the name to ${PERSONA_LIMITS.name} characters or fewer.`);
  if (charCount(tagline) > PERSONA_LIMITS.tagline) throw badRequest(`Keep the tagline to ${PERSONA_LIMITS.tagline} characters or fewer.`);
  if (charCount(approach) > PERSONA_LIMITS.approach) throw badRequest(`Keep the approach to ${PERSONA_LIMITS.approach} characters or fewer.`);
  let eagerness: Eagerness = 'balanced';
  if (b.eagerness !== undefined && b.eagerness !== null) {
    if (!EAGERNESS.includes(b.eagerness as Eagerness)) throw badRequest('Eagerness must be reserved, balanced or eager.');
    eagerness = b.eagerness as Eagerness;
  }
  let defaultVoice: string | null = null;
  if (b.defaultVoice !== undefined && b.defaultVoice !== null) {
    if (typeof b.defaultVoice !== 'string') throw badRequest('The voice must be text.');
    const v = b.defaultVoice.trim();
    if (charCount(v) > MAX_VOICE) throw badRequest(`Keep the voice name to ${MAX_VOICE} characters or fewer.`);
    defaultVoice = v || null;
  }
  return { name, tagline, approach, eagerness, defaultVoice };
}

const sameFields = (v: VersionRow, f: VersionFields): boolean =>
  v.name === f.name && v.tagline === f.tagline && v.approach === f.approach
  && v.eagerness === f.eagerness && (v.default_voice ?? null) === f.defaultVoice;

/** Truncate to n characters (not UTF-16 units). */
const clip = (s: string, n: number): string => {
  const chars = [...s];
  return chars.length <= n ? s : chars.slice(0, n).join('').trimEnd();
};

// ---------- low-level reads ----------

function personaRow(ctx: Ctx, id: string): PersonaRow | null {
  if (!isValidId(id)) return null;
  return (ctx.db.prepare('SELECT * FROM personas WHERE id = ?').get(id) as PersonaRow | undefined) ?? null;
}

function versionRow(ctx: Ctx, id: string | null): VersionRow | null {
  if (!id) return null;
  return (ctx.db.prepare('SELECT * FROM persona_versions WHERE id = ?').get(id) as VersionRow | undefined) ?? null;
}

/** Current version, falling back to the newest one if the pointer is missing (half-written seed). */
function currentVersionRow(ctx: Ctx, p: PersonaRow): VersionRow | null {
  return versionRow(ctx, p.current_version_id)
    ?? (ctx.db.prepare('SELECT * FROM persona_versions WHERE persona_id = ? ORDER BY version DESC LIMIT 1')
      .get(p.id) as VersionRow | undefined)
    ?? null;
}

const visibleTo = (p: PersonaRow, userId: string): boolean => p.owner_id === null || p.owner_id === userId;

/** A persona the user may read (a built-in, or their own, archived or not). 404 otherwise. */
function readablePersona(ctx: Ctx, userId: string, id: string): { row: PersonaRow; current: VersionRow } {
  const row = personaRow(ctx, id);
  if (!row || !visibleTo(row, userId)) throw notFound('That reviewer was not found.');
  const current = currentVersionRow(ctx, row);
  if (!current) throw notFound('That reviewer was not found.');
  return { row, current };
}

/** A persona the user owns. Built-ins and other users' personas are 404 (never 403). */
function ownedPersona(ctx: Ctx, userId: string, id: string): { row: PersonaRow; current: VersionRow } {
  const found = readablePersona(ctx, userId, id);
  if (found.row.owner_id !== userId) throw notFound('That reviewer was not found.');
  return found;
}

/** Insert the next version and point the persona at it. Call inside a transaction (or seeding). */
function insertVersion(ctx: Ctx, personaId: string, f: VersionFields, now: number): VersionRow {
  const next = Number(
    (ctx.db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM persona_versions WHERE persona_id = ?')
      .get(personaId) as { v: number | bigint }).v,
  ) + 1;
  const id = newId();
  ctx.db.prepare(
    `INSERT INTO persona_versions (id, persona_id, version, name, tagline, approach, eagerness, default_voice, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, personaId, next, f.name, f.tagline, f.approach, f.eagerness, f.defaultVoice, now);
  ctx.db.prepare('UPDATE personas SET current_version_id = ? WHERE id = ?').run(id, personaId);
  return versionRow(ctx, id)!;
}

function loadPersona(ctx: Ctx, id: string): Persona {
  const row = personaRow(ctx, id)!;
  return rowToPersona(row, currentVersionRow(ctx, row)!);
}

// ---------- built-ins ----------

const seeded = new WeakSet<object>();

/**
 * Insert any missing built-in, and add a new version to any built-in whose copy changed.
 * Idempotent and cheap after the first call per database handle. Uses no explicit
 * transaction, so it is safe to call from inside someone else's transaction.
 */
export function seedBuiltins(ctx: Ctx, force = false): void {
  if (!force && seeded.has(ctx.db)) return;
  const now = ctx.now();
  for (const b of BUILTIN_PERSONAS) {
    const id = builtinPersonaId(b.key);
    let row = ctx.db.prepare('SELECT * FROM personas WHERE builtin_key = ?').get(b.key) as PersonaRow | undefined;
    if (!row) {
      ctx.db.prepare(
        'INSERT OR IGNORE INTO personas (id, owner_id, builtin_key, current_version_id, archived, created_at) VALUES (?, NULL, ?, NULL, 0, ?)',
      ).run(id, b.key, now);
      row = ctx.db.prepare('SELECT * FROM personas WHERE builtin_key = ?').get(b.key) as unknown as PersonaRow;
    }
    if (bool(row.archived)) ctx.db.prepare('UPDATE personas SET archived = 0 WHERE id = ?').run(row.id);
    const fields: VersionFields = { name: b.name, tagline: b.tagline, approach: b.approach, eagerness: b.eagerness, defaultVoice: null };
    const cur = currentVersionRow(ctx, row);
    if (!cur || !sameFields(cur, fields)) insertVersion(ctx, row.id, fields, now);
    else if (row.current_version_id !== cur.id) ctx.db.prepare('UPDATE personas SET current_version_id = ? WHERE id = ?').run(cur.id, row.id);
  }
  seeded.add(ctx.db);
}

/** Current version of the default built-in reviewer, or null on a bare DB that can't be seeded. */
export function defaultPersonaVersion(ctx: Ctx): PersonaVersion | null {
  const row = ctx.db.prepare('SELECT * FROM personas WHERE builtin_key = ?').get(DEFAULT_PERSONA_KEY) as PersonaRow | undefined;
  if (!row) return null;
  const v = currentVersionRow(ctx, row);
  return v ? rowToVersion(v) : null;
}

/** Built-in order for listing (the order in BUILTIN_PERSONAS). */
const builtinOrder = new Map(BUILTIN_PERSONAS.map((b, i) => [b.key, i] as const));

// ---------- public operations (all scoped by userId) ----------

/** Built-ins first (in their defined order), then the user's own, oldest first. */
export function listPersonas(ctx: Ctx, userId: string, opts: { includeArchived?: boolean } = {}): Persona[] {
  seedBuiltins(ctx);
  const rows = ctx.db.prepare(
    `SELECT * FROM personas WHERE (owner_id IS NULL OR owner_id = ?) ${opts.includeArchived ? '' : 'AND archived = 0'}
     ORDER BY created_at ASC, rowid ASC`,
  ).all(userId) as unknown as PersonaRow[];
  // Built-ins in their defined order, then own personas; Array.sort is stable, so ties keep SQL order.
  const rank = (r: PersonaRow) => (r.owner_id === null ? builtinOrder.get(r.builtin_key ?? '') ?? 999 : 1000);
  const out: Persona[] = [];
  for (const r of [...rows].sort((a, b) => rank(a) - rank(b))) {
    const v = currentVersionRow(ctx, r);
    if (v) out.push(rowToPersona(r, v));
  }
  return out;
}

export function getPersona(ctx: Ctx, userId: string, id: string): Persona {
  seedBuiltins(ctx);
  const { row, current } = readablePersona(ctx, userId, id);
  return rowToPersona(row, current);
}

/** True when the user may pick this persona for a note: a built-in or their own, not archived. */
export function personaUsableBy(ctx: Ctx, userId: string, personaId: string | null | undefined): boolean {
  if (!personaId) return false;
  const row = personaRow(ctx, personaId);
  return !!row && visibleTo(row, userId) && !bool(row.archived);
}

export function createPersona(ctx: Ctx, userId: string, f: VersionFields): Persona {
  return tx(ctx.db, () => {
    const count = Number((ctx.db.prepare('SELECT COUNT(*) AS n FROM personas WHERE owner_id = ?').get(userId) as { n: number | bigint }).n);
    if (count >= MAX_PERSONAS_PER_USER) {
      throw badRequest(`You can keep up to ${MAX_PERSONAS_PER_USER} reviewers. Remove an old one first.`);
    }
    const id = newId();
    const now = ctx.now();
    ctx.db.prepare(
      'INSERT INTO personas (id, owner_id, builtin_key, current_version_id, archived, created_at) VALUES (?, ?, NULL, NULL, 0, ?)',
    ).run(id, userId, now);
    insertVersion(ctx, id, f, now);
    return loadPersona(ctx, id);
  });
}

/**
 * Save an edit as a new version. An edit identical to the current version changes nothing
 * (no empty versions in the history).
 */
export function updatePersona(ctx: Ctx, userId: string, id: string, f: VersionFields): Persona {
  return tx(ctx.db, () => {
    const { current } = ownedPersona(ctx, userId, id);
    if (!sameFields(current, f)) insertVersion(ctx, id, f, ctx.now());
    return loadPersona(ctx, id);
  });
}

/** Archive = hide from lists and pickers. Versions and threads keep everything. */
export function setArchived(ctx: Ctx, userId: string, id: string, archived: boolean): Persona {
  ownedPersona(ctx, userId, id);
  ctx.db.prepare('UPDATE personas SET archived = ? WHERE id = ? AND owner_id = ?').run(archived ? 1 : 0, id, userId);
  return loadPersona(ctx, id);
}

/** A new persona owned by the user, starting at v1 as a copy of the source's current version. */
export function duplicatePersona(ctx: Ctx, userId: string, id: string): Persona {
  seedBuiltins(ctx);
  const { current } = readablePersona(ctx, userId, id);
  const suffix = ' (copy)';
  const name = clip(current.name, PERSONA_LIMITS.name - suffix.length) + suffix;
  return createPersona(ctx, userId, {
    name,
    tagline: current.tagline,
    approach: current.approach,
    eagerness: current.eagerness,
    defaultVoice: current.default_voice ?? null,
  });
}

/** Every version, newest first. Readable for built-ins and the user's own (archived too). */
export function listVersions(ctx: Ctx, userId: string, id: string): PersonaVersion[] {
  seedBuiltins(ctx);
  readablePersona(ctx, userId, id);
  const rows = ctx.db.prepare('SELECT * FROM persona_versions WHERE persona_id = ? ORDER BY version DESC')
    .all(id) as unknown as VersionRow[];
  return rows.map(rowToVersion);
}

/** Restore = a new version copying an old one. The old version stays as it was. */
export function restoreVersion(ctx: Ctx, userId: string, id: string, versionId: unknown): Persona {
  if (typeof versionId !== 'string' || !versionId) throw badRequest('Say which version to restore.');
  return tx(ctx.db, () => {
    const { current } = ownedPersona(ctx, userId, id);
    const old = versionRow(ctx, versionId);
    if (!old || old.persona_id !== id) throw notFound('That version was not found.');
    if (old.id === current.id) return loadPersona(ctx, id);
    insertVersion(ctx, id, {
      name: old.name, tagline: old.tagline, approach: old.approach, eagerness: old.eagerness, defaultVoice: old.default_voice ?? null,
    }, ctx.now());
    return loadPersona(ctx, id);
  });
}

/**
 * One version by id, for showing which reviewer wrote an old thread. Readable when it belongs to
 * a built-in or to one of the user's own personas (archived included). Null otherwise.
 */
export function getPersonaVersion(ctx: Ctx, userId: string, versionId: string): PersonaVersion | null {
  if (!isValidId(versionId)) return null;
  const v = versionRow(ctx, versionId);
  if (!v) return null;
  const p = personaRow(ctx, v.persona_id);
  if (!p || !visibleTo(p, userId)) return null;
  return rowToVersion(v);
}

/** Resolve a persona id to its current version if usable by the user, else null. */
export function usableCurrentVersion(ctx: Ctx, userId: string, personaId: ID | null): PersonaVersion | null {
  if (!personaId) return null;
  const row = personaRow(ctx, personaId);
  if (!row || !visibleTo(row, userId) || bool(row.archived)) return null;
  const v = currentVersionRow(ctx, row);
  return v ? rowToVersion(v) : null;
}
