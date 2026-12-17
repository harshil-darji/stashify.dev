// OWNER: S19 app-shell. One welcome note per user, seeded with an anchored, answered thread.
// Idempotent through users.welcomed. node:sqlite is synchronous and this function never
// awaits, so one call runs start to finish without another request interleaving.
import type { Ctx } from '../lib/http';
import { createNote } from '../notes/create';
import { deriveFromUpdate } from '../notes/ytext';
import { noteBlocks, rowToNoteMeta, type NoteRow } from '../notes/access';
import { addThoughtMessage, insertThought, listThoughts } from '../thoughts/repo';
import { findQuote } from '../../shared/anchor';
import type { Block, NoteMeta } from '../../shared/types';
import {
  WELCOME_DIAGRAM_SVG, WELCOME_ERROR_SENTENCE, WELCOME_FOLLOW_UP, WELCOME_MARKDOWN, WELCOME_QUESTION,
  WELCOME_TITLE, WELCOME_USER_REPLY,
} from './content';

export interface SeedResult {
  note: NoteMeta;
  created: boolean;
}

function latestWelcomeRow(ctx: Ctx, userId: string, liveOnly: boolean): NoteRow | undefined {
  return ctx.db
    .prepare(
      `SELECT * FROM notes WHERE user_id = ? AND is_welcome = 1 ${liveOnly ? 'AND deleted_at IS NULL' : ''}
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(userId) as NoteRow | undefined;
}

/** Blocks of a note row: the stored derivation, or derived from the Yjs state if not stored yet. */
function blocksOf(row: NoteRow): Block[] {
  const stored = noteBlocks(row);
  if (stored.length > 0) return stored;
  return deriveFromUpdate(row.ydoc ? new Uint8Array(row.ydoc) : null).blocks;
}

/** Add the welcome thread to a welcome note unless it already has one. */
function ensureThread(ctx: Ctx, userId: string, row: NoteRow): void {
  if (listThoughts(ctx, userId, row.id).some((t) => t.origin === 'welcome')) return;
  const blocks = blocksOf(row);
  const hit = findQuote(blocks.map((b) => b.text), WELCOME_ERROR_SENTENCE);
  const blockId = hit ? blocks[hit.blockIndex].blockId : null;
  const thoughtId = insertThought(ctx, userId, {
    noteId: row.id,
    kind: 'question',
    origin: 'welcome',
    quote: WELCOME_ERROR_SENTENCE,
    blockId,
    occurrence: hit?.occurrence ?? 0,
  });
  addThoughtMessage(ctx, userId, { thoughtId, author: 'ai', text: WELCOME_QUESTION });
  addThoughtMessage(ctx, userId, { thoughtId, author: 'user', text: WELCOME_USER_REPLY });
  addThoughtMessage(ctx, userId, { thoughtId, author: 'ai', text: WELCOME_FOLLOW_UP, svg: WELCOME_DIAGRAM_SVG });
}

/**
 * Create the welcome note the first time; afterwards return the existing one with
 * created:false (even if the user deleted it, so the client can tell and start a blank note).
 */
export function seedWelcome(ctx: Ctx, userId: string): SeedResult {
  const user = ctx.db.prepare('SELECT welcomed FROM users WHERE id = ?').get(userId) as { welcomed: number } | undefined;
  if (!user) throw new Error('seedWelcome: unknown user');

  if (user.welcomed) {
    const existing = latestWelcomeRow(ctx, userId, false);
    if (existing) return { note: rowToNoteMeta(existing), created: false };
  }

  // Not welcomed yet. A live welcome note may exist from an earlier attempt that stopped
  // part-way: finish it instead of creating a second one.
  let row = latestWelcomeRow(ctx, userId, true);
  const created = !row;
  if (!row) {
    row = createNote(ctx, userId, {
      title: WELCOME_TITLE,
      markdown: WELCOME_MARKDOWN,
      readMode: 'auto',
      isWelcome: true,
    });
  }
  ensureThread(ctx, userId, row);
  ctx.db.prepare('UPDATE users SET welcomed = 1, updated_at = ? WHERE id = ?').run(ctx.now(), userId);
  return { note: rowToNoteMeta(row), created };
}
