// OWNER: S17 web-images. Frozen exports used by S05 and S11 (vision input): loadImageDataUrls.
// Everything else here is for S17's router, plus helpers other slices may call:
//   S16 (public share asset reads): findSharedAsset + sendAsset
//   S14 (delete account): deleteUserAssetFiles
//   S05/S11 (vision prompts): visionContentParts
//
// Storage: DATA_DIR/assets/<userId>/<fileId>, private to the owner. Files are deduped by sha256
// per user: the same bytes pasted twice keep one file on disk (rows may differ by note).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Response } from 'express';
import type { Ctx } from '../lib/http';
import { HttpError, notFound } from '../lib/http';
import { isValidId, newId, sha256 } from '../lib/ids';
import type { Asset } from '../../shared/types';
import { ROUTES } from '../../shared/api';
import type { AiProvider, ContentPart } from '../ai/provider/types';
import { dimensionsOk, imageSize, sniffImageMime } from './sniff';

/** Images passed to a vision model per call. */
export const MAX_VISION_IMAGES = 4;

export interface AssetRow {
  id: string;
  user_id: string;
  note_id: string | null;
  mime: string;
  bytes: number;
  sha256: string;
  storage_path: string;
  created_at: number;
}

export function assetsRoot(ctx: Ctx): string {
  return resolve(ctx.config.dataDir, 'assets');
}

/** Absolute path of a stored file; refuses anything that would escape the user's folder. */
export function assetFilePath(ctx: Ctx, row: Pick<AssetRow, 'user_id' | 'storage_path'>): string {
  const root = assetsRoot(ctx);
  const userDir = resolve(root, row.user_id);
  const p = resolve(root, row.storage_path);
  if (!isValidId(row.user_id) || !p.startsWith(userDir + sep)) throw new Error('bad asset path');
  return p;
}

export function rowToAsset(row: AssetRow): Asset {
  return { id: row.id, noteId: row.note_id, mime: row.mime, bytes: row.bytes, url: ROUTES.asset(row.id), createdAt: row.created_at };
}

/** The user's own asset, or null (unknown and foreign ids look the same). */
export function getOwnedAsset(ctx: Ctx, userId: string, id: string): AssetRow | null {
  if (!isValidId(id)) return null;
  const row = ctx.db.prepare('SELECT * FROM assets WHERE id = ? AND user_id = ?').get(id, userId) as AssetRow | undefined;
  return row ?? null;
}

/**
 * An asset readable through a public share: the token is live, the note is not deleted, and the
 * asset belongs to that very note and its owner. Null otherwise.
 */
export function findSharedAsset(ctx: Ctx, token: string, assetId: string): AssetRow | null {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(token) || !isValidId(assetId)) return null;
  const row = ctx.db.prepare(
    `SELECT a.* FROM assets a
       JOIN shares s ON s.note_id = a.note_id AND s.user_id = a.user_id
       JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
      WHERE s.token = ? AND s.revoked_at IS NULL AND n.deleted_at IS NULL AND a.id = ?`,
  ).get(token, assetId) as AssetRow | undefined;
  return row ?? null;
}

export function readAssetBytes(ctx: Ctx, row: AssetRow): Buffer | null {
  try {
    return readFileSync(assetFilePath(ctx, row));
  } catch {
    return null;
  }
}

/**
 * Send an asset's bytes with safe headers. The default cache policy suits the owner (ids are
 * immutable). Shared reads should pass a shorter, revocation-friendly policy.
 */
export function sendAsset(ctx: Ctx, res: Response, row: AssetRow, opts: { cacheControl?: string } = {}): void {
  const buf = readAssetBytes(ctx, row);
  if (!buf) throw notFound();
  res.status(200);
  res.setHeader('Content-Type', row.mime);
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Cache-Control', opts.cacheControl ?? 'private, max-age=31536000, immutable');
  res.setHeader('ETag', `"${row.sha256}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.end(buf);
}

export const ACCEPTED_UPLOAD_TYPE = /^image\/[a-z0-9.+-]+$/i;

/**
 * Validate and store an uploaded image for this user. Throws HttpError:
 * 400 empty, 413 too large, 415 not a supported image, 404 note not the user's.
 * Returns the row and whether it was newly created.
 */
export function saveAsset(ctx: Ctx, userId: string, noteId: string | null, body: Buffer): { row: AssetRow; created: boolean } {
  if (!isValidId(userId)) throw notFound();
  if (!body || body.length === 0) throw new HttpError(400, 'bad_request', 'The image was empty.');
  if (body.length > ctx.config.maxUploadBytes) throw tooLarge(ctx);
  const mime = sniffImageMime(body);
  if (!mime) throw unsupported();
  if (!dimensionsOk(imageSize(body, mime))) throw new HttpError(413, 'too_large', 'That image is too large to add.');
  if (noteId !== null) {
    if (!isValidId(noteId)) throw notFound('Note not found.');
    const owned = ctx.db.prepare('SELECT 1 AS ok FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(noteId, userId);
    if (!owned) throw notFound('Note not found.');
  }
  const hash = sha256(body);
  const same = ctx.db.prepare(
    'SELECT * FROM assets WHERE user_id = ? AND sha256 = ? AND note_id IS ? ORDER BY created_at LIMIT 1',
  ).get(userId, hash, noteId) as AssetRow | undefined;
  if (same && readAssetBytes(ctx, same)) return { row: same, created: false };

  // Reuse the file of an identical upload (another note), if it is still on disk.
  const twin = ctx.db.prepare(
    'SELECT * FROM assets WHERE user_id = ? AND sha256 = ? ORDER BY created_at LIMIT 1',
  ).get(userId, hash) as AssetRow | undefined;
  let storagePath: string;
  if (twin && existsSync(assetFilePath(ctx, twin))) {
    storagePath = twin.storage_path;
  } else {
    const fileId = newId();
    storagePath = `${userId}/${fileId}`;
    const dest = assetFilePath(ctx, { user_id: userId, storage_path: storagePath });
    mkdirSync(join(assetsRoot(ctx), userId), { recursive: true, mode: 0o700 });
    const tmp = `${dest}.tmp-${process.pid}`;
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, dest);
  }
  const row: AssetRow = {
    id: newId(),
    user_id: userId,
    note_id: noteId,
    mime,
    bytes: body.length,
    sha256: hash,
    storage_path: storagePath,
    created_at: ctx.now(),
  };
  ctx.db.prepare(
    'INSERT INTO assets (id, user_id, note_id, mime, bytes, sha256, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(row.id, row.user_id, row.note_id, row.mime, row.bytes, row.sha256, row.storage_path, row.created_at);
  return { row, created: true };
}

export function tooLarge(ctx: Ctx): HttpError {
  const mb = Math.round((ctx.config.maxUploadBytes / (1024 * 1024)) * 10) / 10;
  return new HttpError(413, 'too_large', `Images can be up to ${mb} MB.`);
}

export function unsupported(): HttpError {
  return new HttpError(415, 'unsupported_media_type', 'Only PNG, JPEG, GIF and WebP images can be added.');
}

/** data: URLs for the user's own image assets (silently skips unknown/foreign ids). Max 4. */
export async function loadImageDataUrls(ctx: Ctx, userId: string, ids: string[]): Promise<string[]> {
  if (!Array.isArray(ids) || ids.length === 0 || !isValidId(userId)) return [];
  const unique = [...new Set(ids.filter((id) => isValidId(id)))];
  const out: string[] = [];
  const stmt = ctx.db.prepare('SELECT * FROM assets WHERE id = ? AND user_id = ?');
  for (const id of unique) {
    if (out.length >= MAX_VISION_IMAGES) break;
    const row = stmt.get(id, userId) as AssetRow | undefined;
    if (!row) continue;
    const buf = readAssetBytes(ctx, row);
    if (!buf) continue;
    const mime = sniffImageMime(buf); // re-check: only real images reach a model
    if (!mime) continue;
    out.push(`data:${mime};base64,${buf.toString('base64')}`);
  }
  return out;
}

/**
 * Vision content parts for a prompt: empty when the provider (or config) has no vision, so
 * callers can always spread the result after their text part.
 */
export async function visionContentParts(ctx: Ctx, provider: Pick<AiProvider, 'vision'> | null, userId: string, ids: string[] | undefined): Promise<ContentPart[]> {
  if (!provider?.vision || !ctx.config.ai.vision || !ids?.length) return [];
  const urls = await loadImageDataUrls(ctx, userId, ids);
  return urls.map((url) => ({ type: 'image_url', image_url: { url } }));
}

/** Remove every stored file of a user (rows go with the user via ON DELETE CASCADE). */
export function deleteUserAssetFiles(ctx: Ctx, userId: string): void {
  if (!isValidId(userId)) return;
  const dir = resolve(assetsRoot(ctx), userId);
  if (!dir.startsWith(assetsRoot(ctx) + sep)) return;
  rmSync(dir, { recursive: true, force: true });
}
