// OWNER: S14 settings-memory. "About you": the person sees, adds, edits and deletes every item.
//   GET    /api/memory      -> MemoryList
//   POST   /api/memory      MemoryCreate -> {item} (201)
//   PATCH  /api/memory/:id  MemoryPatch  -> {item}
//   DELETE /api/memory/:id               -> {ok:true}
// Another user's id is 404, never data.
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { currentUser, h, notFound } from '../lib/http';
import { ROUTES } from '../../shared/api';
import { addMemory, deleteMemory, listMemories, updateMemory } from '../memory/repo';

const MISSING = 'That item is gone.';

export function memoryRouter(ctx: Ctx): Router {
  const r = Router();

  r.get(ROUTES.memory, h((_req, res) => {
    res.json({ items: listMemories(ctx, currentUser(res).id) });
  }));

  r.post(ROUTES.memory, h((req, res) => {
    const item = addMemory(ctx, currentUser(res).id, req.body?.text, 'user');
    res.status(201).json({ item });
  }));

  r.patch(ROUTES.memoryItem(':id'), h((req, res) => {
    const item = updateMemory(ctx, currentUser(res).id, String(req.params.id), req.body?.text);
    if (!item) throw notFound(MISSING);
    res.json({ item });
  }));

  r.delete(ROUTES.memoryItem(':id'), h((req, res) => {
    if (!deleteMemory(ctx, currentUser(res).id, String(req.params.id))) throw notFound(MISSING);
    res.json({ ok: true });
  }));

  return r;
}
