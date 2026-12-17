// OWNER: S15 library-quickfind. Frozen export used by S11 (workspace search in chat) and
// GET /api/search. FTS5 over notes_fts (title + body), scoped to userId, snippet with « » marks
// stripped for prompts. Falls back to LIKE for 1-2 char queries.
import type { Ctx } from '../lib/http';

export interface NoteHit {
  noteId: string;
  title: string;
  folderId: string | null;
  snippet: string;
  /** Lower is better (bm25). */
  rank: number;
}

export function searchNotes(_ctx: Ctx, _userId: string, _q: string, _opts: { excludeNoteId?: string; limit?: number } = {}): NoteHit[] {
  return []; // TODO(S15)
}
