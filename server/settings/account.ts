// OWNER: S14 settings-memory. Delete one account and everything that belongs to it.
// Rows go by ON DELETE CASCADE from users (sessions, folders, notes, thoughts, messages,
// chat, personas + versions, memories, shares, assets, usage). Tables without a foreign key
// (notes_fts, magic_links) and the asset files on disk are removed here explicitly.
// The owner can't leave while other members remain (409 owner_has_members); a sole owner may,
// and the next visitor then sets the site up again.
import { rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { HttpError, type Ctx } from '../lib/http';
import { tx } from '../db/index';
import { isOwner } from '../auth/roles';

/** Throws 409 owner_has_members when `userId` is the owner and other accounts exist. */
export function assertMayDeleteAccount(ctx: Ctx, userId: string): void {
  if (!isOwner(ctx.db, userId)) return;
  const others = ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE id <> ?').get(userId) as { n: number };
  if (Number(others.n) > 0) {
    throw new HttpError(409, 'owner_has_members', 'You own this site and other people still have accounts here. Remove them first.');
  }
}

export function deleteAccount(ctx: Ctx, userId: string): void {
  const row = ctx.db.prepare('SELECT email FROM users WHERE id = ?').get(userId) as { email: string } | undefined;
  if (!row) return;
  tx(ctx.db, () => {
    assertMayDeleteAccount(ctx, userId);
    ctx.db.prepare('DELETE FROM notes_fts WHERE user_id = ?').run(userId);
    ctx.db.prepare('DELETE FROM magic_links WHERE email = ?').run(row.email);
    // Built-in personas have owner_id NULL and are untouched.
    ctx.db.prepare('DELETE FROM personas WHERE owner_id = ?').run(userId);
    ctx.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  removeAssetDir(ctx, userId);
}

function removeAssetDir(ctx: Ctx, userId: string): void {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(userId)) return; // never build a path from anything odd
  const base = resolve(ctx.config.dataDir, 'assets');
  const dir = resolve(join(base, userId));
  if (!dir.startsWith(base + sep)) return;
  rmSync(dir, { recursive: true, force: true });
}
