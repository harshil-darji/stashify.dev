// OWNER: S03 notes-sync. Notes CRUD, Yjs sync and derived text (PLAN.md sections 3 and 7).
import { Router } from 'express';
import * as Y from 'yjs';
import type { Ctx } from '../lib/http';
import { badRequest, currentUser, h, notFound } from '../lib/http';
import { isValidId } from '../lib/ids';
import { createNote } from '../notes/create';
import { getOwnedNote, noteBlocks, rowToNoteMeta, type NoteRow } from '../notes/access';
import { writePlainText } from '../notes/markdown';
import { noteState, syncNote } from '../notes/sync';
import {
  MAX_GOAL_CHARS, MAX_TITLE_CHARS, ensureFolder, getOwnedFolder, indexNote, toB64, unindexNote,
} from '../notes/store';
import { ROUTES, type NoteList, type NoteResponse, type NoteTextResponse, type NoteWithState } from '../../shared/api';
import type { NoteSummary } from '../../shared/types';
import { Y_TITLE_FIELD } from '../../shared/doc';

const SNIPPET_CHARS = 140;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function plainState(title: string, text: string): Uint8Array {
  const doc = new Y.Doc();
  try {
    writePlainText(doc, title, text);
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

const withState = (ctx: Ctx, row: NoteRow): NoteWithState => ({
  note: rowToNoteMeta(row),
  state: toB64(noteState(ctx, row, plainState)),
});

const snippetOf = (body: string): string => {
  const s = body.replace(/\s+/g, ' ').trim();
  return s.length > SNIPPET_CHARS ? `${s.slice(0, SNIPPET_CHARS - 1).trimEnd()}…` : s;
};

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Route param -> id, or 404 (never 400) so malformed ids look like missing ones. */
const paramId = (v: unknown): string => {
  if (!isValidId(v)) throw notFound('Note not found.');
  return v;
};

function personaUsable(ctx: Ctx, userId: string, personaId: string): boolean {
  const row = ctx.db.prepare(
    'SELECT 1 AS ok FROM personas WHERE id = ? AND (owner_id IS NULL OR owner_id = ?) AND archived = 0',
  ).get(personaId, userId);
  return !!row;
}

export function notesRouter(ctx: Ctx): Router {
  const r = Router();

  // ---------- list ----------
  r.get(ROUTES.notes, h((req, res) => {
    const user = currentUser(res);
    const q = req.query as Record<string, unknown>;
    const where: string[] = ['n.user_id = ?', 'n.deleted_at IS NULL'];
    const args: (string | number)[] = [user.id];
    if (typeof q.folderId === 'string' && q.folderId) {
      if (q.folderId === 'none') where.push('n.folder_id IS NULL');
      else { where.push('n.folder_id = ?'); args.push(q.folderId); }
    }
    if (typeof q.q === 'string' && q.q.trim()) {
      const like = `%${likeEscape(q.q.trim().slice(0, 200))}%`;
      where.push("(n.title LIKE ? ESCAPE '\\' OR n.body_text LIKE ? ESCAPE '\\')");
      args.push(like, like);
    }
    const order = q.sort === 'title'
      ? "CASE WHEN n.title = '' THEN 1 ELSE 0 END, n.title COLLATE NOCASE ASC, n.updated_at DESC, n.id"
      : 'n.updated_at DESC, n.id';
    const limitRaw = Number(q.limit ?? DEFAULT_LIMIT);
    const limit = Number.isFinite(limitRaw) ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(limitRaw))) : DEFAULT_LIMIT;
    const offsetRaw = typeof q.cursor === 'string' ? Number(q.cursor) : 0;
    const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;

    const whereSql = where.join(' AND ');
    const total = (ctx.db.prepare(`SELECT COUNT(*) AS c FROM notes n WHERE ${whereSql}`).get(...args) as { c: number }).c;
    const rows = ctx.db.prepare(
      `SELECT n.id, n.title, n.folder_id, n.updated_at, substr(n.body_text, 1, 2000) AS body,
         (SELECT COUNT(*) FROM thoughts t WHERE t.note_id = n.id AND t.user_id = n.user_id AND t.status = 'open') AS open_thoughts
       FROM notes n WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset) as { id: string; title: string; folder_id: string | null; updated_at: number; body: string; open_thoughts: number }[];
    const notes: NoteSummary[] = rows.map((n) => ({
      id: n.id, title: n.title, folderId: n.folder_id, updatedAt: n.updated_at,
      snippet: snippetOf(n.body ?? ''), openThoughts: Number(n.open_thoughts),
    }));
    const next = offset + rows.length;
    const body: NoteList = { notes, nextCursor: next < Number(total) ? String(next) : null, total: Number(total) };
    res.json(body);
  }));

  // ---------- create ----------
  r.post(ROUTES.notes, h((req, res) => {
    const user = currentUser(res);
    const b = (req.body ?? {}) as Record<string, unknown>;
    let title = typeof b.title === 'string' ? b.title : '';
    let folderId: string | null = typeof b.folderId === 'string' && b.folderId ? b.folderId : null;
    if (typeof b.path === 'string' && b.path.trim()) {
      const parts = b.path.split('/');
      if (parts.length > 1) {
        const folderName = parts[0].trim();
        title = parts.slice(1).join('/').trim();
        folderId = folderName ? ensureFolder(ctx, user.id, folderName).id : null;
      } else {
        title = b.path.trim();
      }
    }
    if (title.length > MAX_TITLE_CHARS) throw badRequest(`Titles are at most ${MAX_TITLE_CHARS} characters.`);
    if (b.markdown !== undefined && typeof b.markdown !== 'string') throw badRequest('markdown must be text.');
    const row = createNote(ctx, user.id, {
      id: typeof b.id === 'string' ? b.id : undefined,
      title,
      folderId,
      markdown: (b.markdown as string | undefined) ?? '',
    });
    res.status(201).json(withState(ctx, row));
  }));

  // ---------- read ----------
  r.get('/api/notes/:id', h((req, res) => {
    const user = currentUser(res);
    res.json(withState(ctx, getOwnedNote(ctx, user.id, paramId(req.params.id))));
  }));

  r.get('/api/notes/:id/text', h((req, res) => {
    const user = currentUser(res);
    const row = getOwnedNote(ctx, user.id, paramId(req.params.id));
    const body: NoteTextResponse = { title: row.title, blocks: noteBlocks(row), text: row.body_text };
    res.json(body);
  }));

  // ---------- meta (last writer wins) ----------
  r.patch('/api/notes/:id', h((req, res) => {
    const user = currentUser(res);
    const row = getOwnedNote(ctx, user.id, paramId(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    if ('folderId' in b) {
      if (b.folderId === null || b.folderId === '') { sets.push('folder_id = ?'); args.push(null); }
      else if (typeof b.folderId === 'string') { sets.push('folder_id = ?'); args.push(getOwnedFolder(ctx, user.id, b.folderId).id); }
      else throw badRequest('folderId must be an id or null.');
    }
    if ('readMode' in b) {
      if (b.readMode !== 'auto' && b.readMode !== 'ask') throw badRequest('readMode must be "auto" or "ask".');
      sets.push('read_mode = ?'); args.push(b.readMode);
    }
    if ('goal' in b) {
      if (typeof b.goal !== 'string') throw badRequest('goal must be text.');
      if (b.goal.length > MAX_GOAL_CHARS) throw badRequest(`Goals are at most ${MAX_GOAL_CHARS} characters.`);
      sets.push('goal = ?'); args.push(b.goal.trim());
    }
    if ('personaId' in b) {
      if (b.personaId === null || b.personaId === '') { sets.push('persona_id = ?'); args.push(null); }
      else if (typeof b.personaId === 'string' && personaUsable(ctx, user.id, b.personaId)) { sets.push('persona_id = ?'); args.push(b.personaId); }
      else throw notFound('Persona not found.');
    }
    for (const [key, col] of [['webEnabled', 'web_enabled'], ['voiceEnabled', 'voice_enabled'], ['cowriter', 'cowriter']] as const) {
      if (key in b) {
        if (typeof b[key] !== 'boolean') throw badRequest(`${key} must be true or false.`);
        sets.push(`${col} = ?`); args.push(b[key] ? 1 : 0);
      }
    }
    if (sets.length) {
      ctx.db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args, row.id, user.id);
    }
    const body: NoteResponse = { note: rowToNoteMeta(getOwnedNote(ctx, user.id, row.id)) };
    res.json(body);
  }));

  // ---------- delete / restore / duplicate ----------
  r.delete('/api/notes/:id', h((req, res) => {
    const user = currentUser(res);
    const row = getOwnedNote(ctx, user.id, paramId(req.params.id));
    ctx.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ? AND user_id = ?').run(ctx.now(), row.id, user.id);
    unindexNote(ctx, row.id);
    res.json({ ok: true });
  }));

  r.post('/api/notes/:id/restore', h((req, res) => {
    const user = currentUser(res);
    const id = paramId(req.params.id);
    const row = ctx.db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(id, user.id) as NoteRow | undefined;
    if (!row) throw notFound('Note not found.');
    if (row.deleted_at !== null) {
      ctx.db.prepare('UPDATE notes SET deleted_at = NULL WHERE id = ? AND user_id = ?').run(id, user.id);
      indexNote(ctx, id, user.id, row.title, row.body_text);
    }
    const body: NoteResponse = { note: rowToNoteMeta(getOwnedNote(ctx, user.id, id)) };
    res.json(body);
  }));

  r.post('/api/notes/:id/duplicate', h((req, res) => {
    const user = currentUser(res);
    const src = getOwnedNote(ctx, user.id, paramId(req.params.id));
    const doc = new Y.Doc(); // fresh clientID: the title edit below is a new author, not a clash
    let state: Uint8Array;
    try {
      Y.applyUpdate(doc, noteState(ctx, src, plainState));
      const t = doc.getText(Y_TITLE_FIELD);
      const base = t.toString().trim();
      doc.transact(() => {
        if (base) t.insert(t.length, ' (copy)');
        else t.insert(0, 'Copy');
      });
      state = Y.encodeStateAsUpdate(doc);
    } finally {
      doc.destroy();
    }
    const row = createNote(ctx, user.id, {
      state,
      folderId: src.folder_id,
      readMode: src.read_mode,
      goal: src.goal,
      personaId: src.persona_id,
      webEnabled: src.web_enabled === 1,
      voiceEnabled: src.voice_enabled === 1,
      cowriter: src.cowriter === 1,
    });
    res.json(withState(ctx, row));
  }));

  // ---------- sync ----------
  r.post('/api/notes/:id/sync', h((req, res) => {
    const user = currentUser(res);
    res.json(syncNote(ctx, user.id, paramId(req.params.id), req.body));
  }));

  return r;
}
