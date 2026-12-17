// OWNER: S03 notes-sync. Yjs sync over plain HTTP with state vectors (PLAN.md section 7).
// load row -> apply stored state -> apply client update -> if anything changed, store the full
// state + derived text + FTS -> return what the client is missing. node:sqlite is synchronous and
// nothing here awaits, so load-apply-store is atomic per request.
import * as Y from 'yjs';
import type { Ctx } from '../lib/http';
import { badRequest } from '../lib/http';
import { tx } from '../db/index';
import type { SyncResponse } from '../../shared/api';
import { getOwnedNote, rowToNoteMeta, type NoteRow } from './access';
import { deriveFromDoc } from './ytext';
import { MAX_DOC_BYTES, cleanTitle, fromB64, indexNote, toB64, tooLarge } from './store';

/**
 * S03 addition to SyncResponse (optional field): the server's state vector after the merge.
 * The client uses it as its new `serverSV`, so anything the server could not integrate yet
 * (missing dependencies) is sent again on the next sync instead of being assumed delivered.
 */
export interface SyncResponseExt extends SyncResponse { stateVector?: string }

const EMPTY_UPDATE = new Uint8Array([0, 0]);
const isEmptyUpdate = (u: Uint8Array) => u.byteLength === EMPTY_UPDATE.byteLength && u[0] === 0 && u[1] === 0;

export function syncNote(ctx: Ctx, userId: string, noteId: string, body: unknown): SyncResponseExt {
  const b = (body ?? {}) as { update?: unknown; stateVector?: unknown };
  const update = b.update === null || b.update === undefined || b.update === '' ? null : fromB64(b.update, 'update');
  const sv = fromB64(b.stateVector ?? '', 'stateVector');
  if (update && update.byteLength > MAX_DOC_BYTES) throw tooLarge();
  try {
    if (sv.byteLength) Y.decodeStateVector(sv);
  } catch {
    throw badRequest('stateVector could not be read.');
  }

  return tx(ctx.db, () => {
    const row = getOwnedNote(ctx, userId, noteId);
    const doc = new Y.Doc();
    try {
      if (row.ydoc && row.ydoc.byteLength) Y.applyUpdate(doc, row.ydoc, 'stored');
      let changed = false;
      doc.on('update', () => { changed = true; });
      if (update) {
        const hadPending = !!(doc.store.pendingStructs || doc.store.pendingDs);
        try {
          Y.applyUpdate(doc, update, 'client');
        } catch {
          throw badRequest('That update could not be read.');
        }
        // Updates waiting on missing dependencies are still kept (encodeStateAsUpdate includes them).
        if (!hadPending && (doc.store.pendingStructs || doc.store.pendingDs)) changed = true;
      }

      let current: NoteRow = row;
      if (changed) {
        const state = Y.encodeStateAsUpdate(doc);
        if (state.byteLength > MAX_DOC_BYTES) throw tooLarge();
        const d = deriveFromDoc(doc);
        const title = cleanTitle(d.title);
        const now = Math.max(ctx.now(), row.updated_at);
        ctx.db.prepare(
          `UPDATE notes SET ydoc = ?, revision = revision + 1, updated_at = ?, title = ?, body_text = ?, blocks_json = ?
           WHERE id = ? AND user_id = ?`,
        ).run(state, now, title, d.text, JSON.stringify(d.blocks), row.id, userId);
        indexNote(ctx, row.id, userId, title, d.text);
        current = ctx.db.prepare('SELECT * FROM notes WHERE id = ?').get(row.id) as unknown as NoteRow;
      }

      const diff = sv.byteLength ? Y.encodeStateAsUpdate(doc, sv) : Y.encodeStateAsUpdate(doc);
      return {
        update: isEmptyUpdate(diff) ? null : toB64(diff),
        revision: current.revision,
        note: rowToNoteMeta(current),
        stateVector: toB64(Y.encodeStateVector(doc)),
      };
    } finally {
      doc.destroy();
    }
  });
}

/**
 * The stored state of a note, materialising one for legacy rows that have text but no Yjs doc
 * (e.g. inserted directly by tests). Stored once so every reader sees the same block ids.
 */
export function noteState(ctx: Ctx, row: NoteRow, build: (title: string, text: string) => Uint8Array): Uint8Array {
  if (row.ydoc && row.ydoc.byteLength) return row.ydoc;
  const state = build(row.title, row.body_text);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const d = deriveFromDoc(doc);
    ctx.db.prepare('UPDATE notes SET ydoc = ?, blocks_json = ? WHERE id = ? AND user_id = ? AND ydoc IS NULL')
      .run(state, JSON.stringify(d.blocks), row.id, row.user_id);
  } finally {
    doc.destroy();
  }
  const fresh = ctx.db.prepare('SELECT ydoc FROM notes WHERE id = ?').get(row.id) as { ydoc: Uint8Array | null } | undefined;
  return fresh?.ydoc ?? state;
}
