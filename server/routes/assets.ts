// OWNER: S17 web-images.
//   POST /api/assets?noteId=   raw image body (Content-Type image/*), ≤ config.maxUploadBytes
//   GET  /api/assets/:id        bytes, owner only (another user's id → 404)
// Public reads with ?share=<token> are answered by S16's publicShareRouter (mounted before
// auth); a signed-in non-owner with a valid ?share= is also served here, through the same check.
import express, { Router, type Request } from 'express';
import type { Ctx } from '../lib/http';
import { badRequest, currentUser, h, notFound } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import type { AssetResponse } from '../../shared/api';
import type { User } from '../../shared/types';
import { ACCEPTED_UPLOAD_TYPE, findSharedAsset, getOwnedAsset, rowToAsset, saveAsset, sendAsset, tooLarge, unsupported } from '../assets/store';

/** Shared-link reads may be revoked, so they are cached briefly. */
export const SHARED_ASSET_CACHE = 'private, max-age=300';

const userKey = (req: Request): string => ((req.res?.locals.user as User | undefined)?.id ?? req.ip ?? 'unknown');

export function assetsRouter(ctx: Ctx): Router {
  const r = Router();
  const raw = express.raw({ type: () => true, limit: ctx.config.maxUploadBytes });

  r.post(
    '/api/assets',
    rateLimit({ windowMs: 10 * 60 * 1000, max: 200, key: (req) => `asset-upload:${userKey(req)}` }),
    (req, _res, next) => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim();
      if (!ACCEPTED_UPLOAD_TYPE.test(type) || /svg/i.test(type)) { next(unsupported()); return; }
      const len = Number(req.headers['content-length'] ?? NaN);
      if (Number.isFinite(len) && len > ctx.config.maxUploadBytes) { next(tooLarge(ctx)); return; }
      next();
    },
    (req, res, next) => {
      raw(req, res, (err?: unknown) => {
        const e = err as { type?: string } | undefined;
        if (e?.type === 'entity.too.large') { next(tooLarge(ctx)); return; }
        next(err as Error | undefined);
      });
    },
    h((req, res) => {
      const user = currentUser(res);
      const q = req.query.noteId;
      if (q !== undefined && typeof q !== 'string') throw badRequest('noteId must be a single value.');
      const noteId = q ? q : null;
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const { row, created } = saveAsset(ctx, user.id, noteId, body);
      const out: AssetResponse = { asset: rowToAsset(row) };
      res.status(created ? 201 : 200).json(out);
    }),
  );

  r.get('/api/assets/:id', h((req, res) => {
    const user = currentUser(res);
    const id = String(req.params.id);
    let row = getOwnedAsset(ctx, user.id, id);
    let cacheControl: string | undefined;
    if (!row && typeof req.query.share === 'string') {
      row = findSharedAsset(ctx, req.query.share, id);
      cacheControl = SHARED_ASSET_CACHE;
    }
    if (!row) throw notFound();
    if (req.headers['if-none-match'] === `"${row.sha256}"`) {
      res.status(304).setHeader('Cache-Control', cacheControl ?? 'private, max-age=31536000, immutable');
      res.end();
      return;
    }
    sendAsset(ctx, res, row, { cacheControl });
  }));

  return r;
}
