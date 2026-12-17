// OWNER: S16 share-export. Two routers: publicShareRouter (no auth: /api/public/shares/:token
// and GET /api/assets/:id?share=<token>, which must call next() when no ?share= is given)
// and sharesRouter (signed-in: /api/notes/:id/share GET/POST/DELETE).
import { Router, type Response } from 'express';
import { z } from 'zod';
import { badRequest, currentUser, h, notFound, type Ctx } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { getOwnedNote } from '../notes/access';
import { PAGES, type ShareState } from '../../shared/api';
import type { Share } from '../../shared/types';
import { getActiveShare, resolvePublicToken, revokeShares, upsertShare } from '../shares/repo';
import { buildPublicShare } from '../shares/publicNote';
import { loadSharedAsset } from '../shares/publicAsset';

const ShareCreateSchema = z.object({ withThoughts: z.boolean().optional() }).strict();

/** Headers for everything served to signed-out readers of a share. */
function publicHeaders(res: Response): void {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

export function shareUrl(ctx: Ctx, token: string): string {
  return `${ctx.config.publicUrl}${PAGES.share(token)}`;
}

function shareState(ctx: Ctx, share: Share | null): ShareState {
  return { share, url: share ? shareUrl(ctx, share.token) : null };
}

export function publicShareRouter(ctx: Ctx): Router {
  const r = Router();
  // Tokens carry 192 bits, so this is about load, not guessing.
  const limiter = rateLimit({ windowMs: 60_000, max: 300 });

  r.get('/api/public/shares/:token', limiter, h((req, res) => {
    publicHeaders(res);
    res.setHeader('Cache-Control', 'no-store');
    const share = resolvePublicToken(ctx, req.params.token);
    const body = share ? buildPublicShare(ctx, share) : null;
    if (!body) throw notFound('This link is not active.');
    res.json(body);
  }));

  // Image bytes for a shared note. Without ?share= this is the owner's route (S17): pass on.
  r.get('/api/assets/:id', (req, res, next) => {
    if (req.query.share === undefined) { next(); return; }
    limiter(req, res, () => {
      publicHeaders(res);
      const share = resolvePublicToken(ctx, req.query.share);
      const asset = share ? loadSharedAsset(ctx, share, String(req.params.id)) : null;
      if (!asset) { res.status(404).json({ error: 'not_found', message: 'Not found.' }); return; }
      res.setHeader('Content-Type', asset.mime);
      res.setHeader('Content-Length', String(asset.bytes.byteLength));
      // Short and private, so a revoked link stops showing images soon after.
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.end(asset.bytes);
    });
  });

  return r;
}

export function sharesRouter(ctx: Ctx): Router {
  const r = Router();

  r.get('/api/notes/:id/share', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    res.json(shareState(ctx, getActiveShare(ctx, user.id, note.id)));
  }));

  r.post('/api/notes/:id/share', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const parsed = ShareCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest('Send { withThoughts: boolean }.');
    const share = upsertShare(ctx, user.id, note.id, parsed.data.withThoughts ?? false);
    res.json(shareState(ctx, share));
  }));

  r.delete('/api/notes/:id/share', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    revokeShares(ctx, user.id, note.id);
    res.json({ ok: true });
  }));

  return r;
}
