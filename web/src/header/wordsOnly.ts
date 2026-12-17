// OWNER: S10 note-header. "Only my words": a per-note view that hides the AI's marks
// (dotted anchors, margin cards, connectors) so the writer can reread their own text.
// It is a view, not data: persisted per note in this browser (localStorage), applied as
// `data-words-only` on <html>, which header.css uses to hide the marks. Other slices may read
// `useWordsOnly(noteId)` / `wordsOnlyStore` if they want to react (e.g. skip layout work).
import { useEffect } from 'react';
import { STORAGE_PREFIX } from '../../../shared/brand';
import { createStore, useStore } from '../lib/store';

export const WORDS_ONLY_ATTR = 'data-words-only';

const key = (noteId: string) => `${STORAGE_PREFIX}:wordsOnly:${noteId}`;

export const wordsOnlyStore = createStore<{ byNote: Record<string, boolean> }>({ byNote: {} });

export function readWordsOnly(noteId: string): boolean {
  const known = wordsOnlyStore.get().byNote[noteId];
  if (known !== undefined) return known;
  try {
    return window.localStorage.getItem(key(noteId)) === '1';
  } catch {
    return false;
  }
}

export function setWordsOnly(noteId: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(key(noteId), '1');
    else window.localStorage.removeItem(key(noteId));
  } catch {
    /* private mode: keep it for this page only */
  }
  wordsOnlyStore.set((s) => ({ byNote: { ...s.byNote, [noteId]: on } }));
}

/** Current value for a note, and keeps <html data-words-only> in step while mounted. */
export function useWordsOnly(noteId: string): boolean {
  const stored = useStore(wordsOnlyStore, (s) => s.byNote[noteId]);
  const on = stored ?? readWordsOnly(noteId);
  useEffect(() => {
    const root = document.documentElement;
    if (on) root.setAttribute(WORDS_ONLY_ATTR, '');
    else root.removeAttribute(WORDS_ONLY_ATTR);
    return () => root.removeAttribute(WORDS_ONLY_ATTR);
  }, [on]);
  return on;
}
