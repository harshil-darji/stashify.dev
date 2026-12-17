// OWNER: S05 ai-tasks. Frozen exports used by S11 chat.
// Long-note handling so nothing in the middle is missed (weaknesses 3 and 4).

export interface Chunk {
  index: number;
  /** Original text of the chunk (one or more whole blocks, <= ~1200 chars). */
  text: string;
  /** Char offset of the chunk within the note text. */
  start: number;
}

/** Split note text (blocks joined by blank lines) into chunks of whole blocks. */
export function chunkNote(_text: string, _maxChars = 1200): Chunk[] {
  return []; // TODO(S05)
}

/** BM25-lite keyword ranking of chunks against a query (plus an optional anchor text). */
export function retrieveChunks(_text: string, _query: string, _k = 6): Chunk[] {
  return []; // TODO(S05)
}

/**
 * The note context for a prompt: whole note if <= MAX_NOTE_CONTEXT_CHARS, otherwise the
 * title, the first ~2k chars, and a window around `focus` (target text), with "[…]" gaps.
 */
export function windowNote(text: string, _focus: string, _max?: number): string {
  return text; // TODO(S05)
}
