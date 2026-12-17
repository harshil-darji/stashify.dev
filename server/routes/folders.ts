// OWNER: S03 notes-sync. One level of folders: list, create, rename/reorder, delete (notes move to no folder).
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { HttpError, badRequest, currentUser, h, notFound } from '../lib/http';
import { isValidId } from '../lib/ids';
import { tx } from '../db/index';
import { ROUTES, type FolderList } from '../../shared/api';
import { cleanFolderName, findFolderByName, getOwnedFolder, insertFolder, rowToFolder } from '../notes/store';

const exists = () => new HttpError(409, 'folder_exists', 'You already have a folder with that name.');

const paramId = (v: unknown): string => {
  if (!isValidId(v)) throw notFound('Folder not found.');
  return v;
};

export function foldersRouter(ctx: Ctx): Router {
  const r = Router();

  r.get(ROUTES.folders, h((_req, res) => {
    const user = currentUser(res);
    const rows = ctx.db.prepare(
      'SELECT * FROM folders WHERE user_id = ? ORDER BY sort_order ASC, name COLLATE NOCASE ASC',
    ).all(user.id) as unknown as Parameters<typeof rowToFolder>[0][];
    const body: FolderList = { folders: rows.map(rowToFolder) };
    res.json(body);
  }));

  r.post(ROUTES.folders, h((req, res) => {
    const user = currentUser(res);
    const name = cleanFolderName((req.body ?? {}).name);
    if (findFolderByName(ctx, user.id, name)) throw exists();
    res.status(201).json({ folder: rowToFolder(insertFolder(ctx, user.id, name)) });
  }));

  r.patch('/api/folders/:id', h((req, res) => {
    const user = currentUser(res);
    const row = getOwnedFolder(ctx, user.id, paramId(req.params.id));
    const b = (req.body ?? {}) as Record<string, unknown>;
    if ('name' in b) {
      const name = cleanFolderName(b.name);
      const clash = findFolderByName(ctx, user.id, name);
      if (clash && clash.id !== row.id) throw exists();
      ctx.db.prepare('UPDATE folders SET name = ? WHERE id = ? AND user_id = ?').run(name, row.id, user.id);
    }
    if ('sortOrder' in b) {
      if (typeof b.sortOrder !== 'number' || !Number.isInteger(b.sortOrder) || Math.abs(b.sortOrder) > 1_000_000) {
        throw badRequest('sortOrder must be a whole number.');
      }
      ctx.db.prepare('UPDATE folders SET sort_order = ? WHERE id = ? AND user_id = ?').run(b.sortOrder, row.id, user.id);
    }
    res.json({ folder: rowToFolder(getOwnedFolder(ctx, user.id, row.id)) });
  }));

  r.delete('/api/folders/:id', h((req, res) => {
    const user = currentUser(res);
    const row = getOwnedFolder(ctx, user.id, paramId(req.params.id));
    tx(ctx.db, () => {
      ctx.db.prepare('UPDATE notes SET folder_id = NULL WHERE folder_id = ? AND user_id = ?').run(row.id, user.id);
      ctx.db.prepare('DELETE FROM folders WHERE id = ? AND user_id = ?').run(row.id, user.id);
    });
    res.json({ ok: true });
  }));

  return r;
}
