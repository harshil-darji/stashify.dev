// OWNER: S05 ai-tasks. Thread list, status changes (resolve, dismiss, pin), delete, make-a-note.
import { Router } from 'express';
import { z } from 'zod';
import { ROUTES } from '../../shared/api';
import type { NoteWithState, ThoughtList, ThoughtResponse } from '../../shared/api';
import { badRequest, currentUser, h, notFound, type Ctx } from '../lib/http';
import { getOwnedNote, rowToNoteMeta } from '../notes/access';
import { createNote } from '../notes/create';
import { deleteThought, getThought, listThoughts, updateThought } from '../thoughts/repo';
import { threadNoteTitle, threadToMarkdown } from '../thoughts/toNote';

const patchSchema = z
  .object({ status: z.enum(['open', 'resolved', 'dismissed']).optional(), pinned: z.boolean().optional() })
  .strict()
  .refine((p) => p.status !== undefined || p.pinned !== undefined, 'nothing to change');

export function thoughtsRouter(ctx: Ctx): Router {
  const r = Router();

  r.get(ROUTES.noteThoughts(':id'), h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const body: ThoughtList = { thoughts: listThoughts(ctx, user.id, note.id) };
    res.json(body);
  }));

  r.patch(ROUTES.thought(':id'), h((req, res) => {
    const user = currentUser(res);
    const p = patchSchema.safeParse(req.body);
    if (!p.success) throw badRequest('Send a status (open, resolved, dismissed) or pinned (true/false).');
    const t = updateThought(ctx, user.id, String(req.params.id), p.data);
    if (!t) throw notFound('Thread not found.');
    const body: ThoughtResponse = { thought: t };
    res.json(body);
  }));

  r.delete(ROUTES.thought(':id'), h((req, res) => {
    const user = currentUser(res);
    if (!deleteThought(ctx, user.id, String(req.params.id))) throw notFound('Thread not found.');
    res.json({ ok: true });
  }));

  r.post(ROUTES.thoughtToNote(':id'), h((req, res) => {
    const user = currentUser(res);
    const t = getThought(ctx, user.id, String(req.params.id));
    if (!t) throw notFound('Thread not found.');
    const from = ctx.db.prepare('SELECT title, folder_id FROM notes WHERE id = ? AND user_id = ?').get(t.noteId, user.id) as
      | { title: string; folder_id: string | null }
      | undefined;
    const row = createNote(ctx, user.id, {
      title: threadNoteTitle(t),
      markdown: threadToMarkdown(t, from?.title ?? ''),
      folderId: from?.folder_id ?? null,
    });
    // Re-read through the owner check so the response matches GET /api/notes/:id.
    const owned = getOwnedNote(ctx, user.id, row.id);
    const body: NoteWithState = {
      note: rowToNoteMeta(owned),
      state: owned.ydoc ? Buffer.from(owned.ydoc).toString('base64') : '',
    };
    res.status(201).json(body);
  }));

  return r;
}
