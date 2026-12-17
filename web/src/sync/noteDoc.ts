// OWNER: S03 notes-sync. Frozen exports: openNoteDoc, NoteDoc, YDoc.
// One Y.Doc per open note: persisted in IndexedDB (y-indexeddb), live across tabs of this
// browser (BroadcastChannel), synced to the server with POST /api/notes/:id/sync
// (state-vector diff, debounced 400ms after local change, every 4s while visible, on focus,
// on 'online'). Writes noteSession.saveStatus. Never drops local edits.

/** S03: replace with `import type * as Y from 'yjs'; export type YDoc = Y.Doc;` once deps are installed. */
export type YDoc = unknown;

export interface NoteDoc {
  noteId: string;
  ydoc: YDoc;
  /** Resolves once local IndexedDB state is loaded (editor may mount after this). */
  whenLocalReady: Promise<void>;
  /** Push now (e.g. before navigation). Resolves true when the server has everything. */
  flush(): Promise<boolean>;
  destroy(): void;
}

/** `initialState` = base64 full update from GET /api/notes/:id (merged into the local doc). */
export function openNoteDoc(_noteId: string, _initialState: string | null): NoteDoc {
  throw new Error('TODO(S03): openNoteDoc');
}
