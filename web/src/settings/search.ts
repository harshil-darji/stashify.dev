// OWNER: S14 settings-memory. Matching for the settings search box.
import { createContext, useContext } from 'react';

/** Lowercase, strip accents, collapse spaces. */
export function fold(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Every word of the query must start a word in the haystack ("dar the" finds "Dark theme"). */
export function matchesQuery(query: string, ...haystack: (string | string[] | undefined)[]): boolean {
  const q = fold(query);
  if (!q) return true;
  const words = fold(haystack.flat().filter(Boolean).join(' ')).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((t) => words.some((w) => w.startsWith(t)));
}

export interface SearchState {
  query: string;
  /** The whole section matched (by its name/keywords): show every row. */
  sectionHit: boolean;
}

export const SettingsSearchContext = createContext<SearchState>({ query: '', sectionHit: true });
export const useSettingsSearch = () => useContext(SettingsSearchContext);
