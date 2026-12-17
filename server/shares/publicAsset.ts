// OWNER: S16 share-export. Image bytes for a public share: only assets that belong to the
// shared note (and to the user who shared it) are ever served.
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Ctx } from '../lib/http';
import type { ResolvedShare } from './repo';

const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;

export interface PublicAsset { mime: string; bytes: Buffer }

export function loadSharedAsset(ctx: Ctx, share: ResolvedShare, assetId: string): PublicAsset | null {
  const row = ctx.db.prepare(
    'SELECT mime, storage_path FROM assets WHERE id = ? AND note_id = ? AND user_id = ?',
  ).get(assetId, share.noteId, share.userId) as { mime: string; storage_path: string } | undefined;
  if (!row || !IMAGE_MIME.test(row.mime)) return null;
  const root = resolve(join(ctx.config.dataDir, 'assets'));
  const file = resolve(root, row.storage_path);
  if (!file.startsWith(root + sep) || !existsSync(file)) return null;
  try {
    return { mime: row.mime, bytes: readFileSync(file) };
  } catch {
    return null;
  }
}
