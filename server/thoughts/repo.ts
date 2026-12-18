// OWNER: S05 ai-tasks. Frozen exports used by S07/S09 (via routes), S16 (public share), S19 (welcome).
import type { Ctx } from '../lib/http';
import { bool, parseJson } from '../db/index';
import { newId } from '../lib/ids';
import type { Source, Thought, ThoughtKind, ThoughtMessage, ThoughtOrigin, ThoughtStatus } from '../../shared/types';

interface ThoughtRow {
  id: string; user_id: string; note_id: string; kind: ThoughtKind; status: ThoughtStatus; pinned: number;
  origin: ThoughtOrigin; quote: string; block_id: string | null; occurrence: number; persona_id: string | null;
  persona_version_id: string | null; created_at: number; updated_at: number;
}
interface MessageRow {
  id: string; thought_id: string; author: 'user' | 'ai'; text: string; svg: string | null; sources_json: string; created_at: number;
}

const toMsg = (m: MessageRow): ThoughtMessage => ({
  id: m.id, thoughtId: m.thought_id, author: m.author, text: m.text, svg: m.svg,
  sources: parseJson<Source[]>(m.sources_json, []), createdAt: m.created_at,
});

function hydrate(ctx: Ctx, rows: ThoughtRow[]): Thought[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const msgs = ctx.db
    .prepare(`SELECT * FROM thought_messages WHERE thought_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at, rowid`)
    .all(...ids) as unknown as MessageRow[];
  const by = new Map<string, ThoughtMessage[]>();
  for (const m of msgs) {
    const list = by.get(m.thought_id) ?? [];
    list.push(toMsg(m));
    by.set(m.thought_id, list);
  }
  return rows.map((r) => ({
    id: r.id, noteId: r.note_id, kind: r.kind, status: r.status, pinned: bool(r.pinned), origin: r.origin,
    quote: r.quote, blockId: r.block_id, occurrence: r.occurrence, personaId: r.persona_id,
    personaVersionId: r.persona_version_id, createdAt: r.created_at, updatedAt: r.updated_at,
    messages: by.get(r.id) ?? [],
  }));
}

export function listThoughts(ctx: Ctx, userId: string, noteId: string, statuses?: ThoughtStatus[]): Thought[] {
  const st = statuses ?? ['open', 'resolved', 'dismissed'];
  const rows = ctx.db
    .prepare(`SELECT * FROM thoughts WHERE user_id = ? AND note_id = ? AND status IN (${st.map(() => '?').join(',')}) ORDER BY created_at, rowid`)
    .all(userId, noteId, ...st) as unknown as ThoughtRow[];
  return hydrate(ctx, rows);
}

export function getThought(ctx: Ctx, userId: string, id: string): Thought | null {
  const row = ctx.db.prepare('SELECT * FROM thoughts WHERE id = ? AND user_id = ?').get(id, userId) as ThoughtRow | undefined;
  return row ? hydrate(ctx, [row])[0] : null;
}

export interface NewThought {
  id?: string;
  noteId: string;
  kind: ThoughtKind;
  origin: ThoughtOrigin;
  quote: string;
  blockId: string | null;
  occurrence?: number;
  personaId?: string | null;
  personaVersionId?: string | null;
}

export function insertThought(ctx: Ctx, userId: string, t: NewThought): string {
  const id = t.id ?? newId();
  const now = ctx.now();
  ctx.db.prepare(
    `INSERT INTO thoughts (id, user_id, note_id, kind, status, pinned, origin, quote, block_id, occurrence, persona_id, persona_version_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'open', 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, t.noteId, t.kind, t.origin, t.quote, t.blockId, t.occurrence ?? 0, t.personaId ?? null, t.personaVersionId ?? null, now, now);
  return id;
}

export function addThoughtMessage(
  ctx: Ctx,
  userId: string,
  m: { id?: string; thoughtId: string; author: 'user' | 'ai'; text: string; svg?: string | null; sources?: Source[] },
): string {
  const id = m.id ?? newId();
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO thought_messages (id, thought_id, user_id, author, text, svg, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, m.thoughtId, userId, m.author, m.text, m.svg ?? null, JSON.stringify(m.sources ?? []), now);
  ctx.db.prepare('UPDATE thoughts SET updated_at = ? WHERE id = ?').run(now, m.thoughtId);
  return id;
}

export function updateThought(ctx: Ctx, userId: string, id: string, patch: { status?: ThoughtStatus; pinned?: boolean }): Thought | null {
  const t = getThought(ctx, userId, id);
  if (!t) return null;
  ctx.db.prepare('UPDATE thoughts SET status = ?, pinned = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
    patch.status ?? t.status, (patch.pinned ?? t.pinned) ? 1 : 0, ctx.now(), id, userId,
  );
  return getThought(ctx, userId, id);
}

/** Set one status on many threads of one note. Ids that aren't this user's threads on this
 *  note are skipped. Returns the threads that changed. */
export function setThoughtsStatus(ctx: Ctx, userId: string, noteId: string, ids: string[], status: ThoughtStatus): Thought[] {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const now = ctx.now();
  const marks = unique.map(() => '?').join(',');
  const where = `user_id = ? AND note_id = ? AND status <> ? AND id IN (${marks})`;
  const rows = ctx.db.prepare(`SELECT id FROM thoughts WHERE ${where}`).all(userId, noteId, status, ...unique) as { id: string }[];
  if (rows.length === 0) return [];
  ctx.db.prepare(`UPDATE thoughts SET status = ?, updated_at = ? WHERE ${where}`).run(status, now, userId, noteId, status, ...unique);
  const changed = rows.map((r) => r.id);
  const got = ctx.db
    .prepare(`SELECT * FROM thoughts WHERE user_id = ? AND id IN (${changed.map(() => '?').join(',')}) ORDER BY created_at, rowid`)
    .all(userId, ...changed) as unknown as ThoughtRow[];
  return hydrate(ctx, got);
}

export function deleteThought(ctx: Ctx, userId: string, id: string): boolean {
  const r = ctx.db.prepare('DELETE FROM thoughts WHERE id = ? AND user_id = ?').run(id, userId);
  return Number(r.changes) > 0;
}
