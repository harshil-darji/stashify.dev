// OWNER: S15 library-quickfind. GET /api/search?q=[&limit=][&exclude=] → SearchResponse.
// Scoped to the signed-in user; never errors on odd query text.
import { Router } from 'express';
import { ROUTES, type SearchResponse } from '../../shared/api';
import { currentUser, h, type Ctx } from '../lib/http';
import { searchNotes, SEARCH_MAX_QUERY } from '../library/search';

const str = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

export function searchRouter(ctx: Ctx): Router {
  const r = Router();
  r.get(ROUTES.search, h((req, res) => {
    const user = currentUser(res);
    const q = str(req.query.q).slice(0, SEARCH_MAX_QUERY * 2);
    const limitRaw = Number.parseInt(str(req.query.limit), 10);
    const exclude = str(req.query.exclude) || undefined;
    const hits = searchNotes(ctx, user.id, q, { limit: Number.isFinite(limitRaw) ? limitRaw : undefined, excludeNoteId: exclude });
    const body: SearchResponse = {
      results: hits.map((x) => ({ noteId: x.noteId, title: x.title, snippet: x.snippet, folderId: x.folderId })),
    };
    res.set('Cache-Control', 'no-store');
    res.json(body);
  }));
  return r;
}
