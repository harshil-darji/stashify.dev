// OWNER: S16 share-export. Builds the public payload for one shared note, and nothing else.
// The Yjs state is re-encoded into a fresh doc so that deleted text, edit history and the
// author's Yjs client ids never leave the server.
import * as Y from 'yjs';
import type { Ctx } from '../lib/http';
import type { PublicShare } from '../../shared/api';
import type { Thought } from '../../shared/types';
import { Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import { listThoughts } from '../thoughts/repo';
import type { ResolvedShare } from './repo';

interface PublicNoteRow { title: string; ydoc: Uint8Array | null; updated_at: number; display_name: string | null }

/** A clean Yjs update holding only the live body and title (no tombstones, no history). */
export function cleanDocState(state: Uint8Array | null): Uint8Array {
  const fresh = new Y.Doc();
  if (state && state.byteLength > 0) {
    const src = new Y.Doc();
    try {
      Y.applyUpdate(src, state);
    } catch {
      return Y.encodeStateAsUpdate(fresh);
    }
    const body = src.getXmlFragment(Y_BODY_FIELD).toArray();
    const title = src.getText(Y_TITLE_FIELD).toString();
    fresh.transact(() => {
      const clones = body
        .map((n) => (n instanceof Y.XmlElement || n instanceof Y.XmlText ? n.clone() : null))
        .filter((n): n is Y.XmlElement | Y.XmlText => n !== null);
      if (clones.length) fresh.getXmlFragment(Y_BODY_FIELD).insert(0, clones);
      if (title) fresh.getText(Y_TITLE_FIELD).insert(0, title);
    });
    src.destroy();
  }
  const out = Y.encodeStateAsUpdate(fresh);
  fresh.destroy();
  return out;
}

/** Margin notes safe to publish: open and resolved only, internal persona ids removed. */
export function publicThoughts(ctx: Ctx, share: ResolvedShare): Thought[] {
  return listThoughts(ctx, share.userId, share.noteId, ['open', 'resolved']).map((t) => ({
    ...t,
    personaId: null,
    personaVersionId: null,
    messages: t.messages.map((m) => ({ ...m, sources: m.sources.filter((s) => /^https?:\/\//i.test(s.url)) })),
  }));
}

export function buildPublicShare(ctx: Ctx, share: ResolvedShare): PublicShare | null {
  const row = ctx.db.prepare(
    `SELECT n.title, n.ydoc, n.updated_at, u.display_name
       FROM notes n JOIN users u ON u.id = n.user_id
      WHERE n.id = ? AND n.user_id = ? AND n.deleted_at IS NULL`,
  ).get(share.noteId, share.userId) as PublicNoteRow | undefined;
  if (!row) return null;
  const state = cleanDocState(row.ydoc ? new Uint8Array(row.ydoc) : null);
  return {
    title: row.title,
    state: Buffer.from(state).toString('base64'),
    thoughts: share.withThoughts ? publicThoughts(ctx, share) : null,
    authorName: row.display_name?.trim() || null,
    updatedAt: row.updated_at,
  };
}
