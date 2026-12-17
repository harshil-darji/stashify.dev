// OWNER: S15 library-quickfind. Pure parsing for the quick-find box (no DOM, unit-tested).
//
//   "Plan"            → a note titled "Plan", no folder
//   "Ideas / Plan"    → "Plan" filed in the folder "Ideas" (created if missing)
//   "Ideas/ Plan"     → same (whitespace on at least one side of the slash)
//   "A/B testing"     → a plain title: a slash inside a word never makes a folder
//   "Ideas /"         → an untitled note in "Ideas"
import type { NoteCreate } from '../../../shared/api';
import type { Folder } from '../../../shared/types';

export const MAX_TITLE = 200;
export const MAX_FOLDER = 80;

export interface QuickFindInput {
  /** The raw text, whitespace collapsed. */
  query: string;
  /** Title for a new note (may be ''). */
  title: string;
  /** Folder name typed before " / ", or null. */
  folder: string | null;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

export function parseQuickFind(raw: string): QuickFindInput {
  const query = collapse(raw ?? '');
  // First slash with whitespace on at least one side. Slashes inside words ("A/B") don't count.
  const m = /^(.*?)(?:\s\/\s?|\s?\/\s)(.*)$/s.exec(query);
  if (!m) return { query, title: query.slice(0, MAX_TITLE), folder: null };
  const folder = collapse(m[1]).slice(0, MAX_FOLDER);
  const title = collapse(m[2]).slice(0, MAX_TITLE);
  if (!folder) return { query, title, folder: null };
  return { query, title, folder };
}

/** Case- and accent-insensitive folder lookup. */
export function findFolder(folders: Folder[], name: string): Folder | null {
  const key = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().trim();
  const k = key(name);
  return folders.find((f) => key(f.name) === k) ?? null;
}

/**
 * The POST /api/notes body for "create" from quick find. An existing folder (matched
 * case-insensitively) is used by id; a new folder goes through `path`, which the server
 * creates. `id` lets the caller navigate before the response arrives.
 */
export function createRequestFor(input: QuickFindInput, folders: Folder[], id?: string): NoteCreate {
  const base: NoteCreate = id ? { id } : {};
  if (!input.folder) return { ...base, title: input.title };
  const existing = findFolder(folders, input.folder);
  if (existing) return { ...base, title: input.title, folderId: existing.id };
  return { ...base, path: `${input.folder} / ${input.title}` };
}

/** What the "create" row says, e.g. `Create "Plan" in Ideas (new folder)`. */
export function createLabel(input: QuickFindInput, folders: Folder[]): { title: string; where: string | null; newFolder: boolean } {
  const title = input.title || 'Untitled';
  if (!input.folder) return { title, where: null, newFolder: false };
  const existing = findFolder(folders, input.folder);
  return { title, where: existing ? existing.name : input.folder, newFolder: !existing };
}

/** Split `text` into parts, marking case-insensitive occurrences of the query's words (for highlight). */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => w.length > 0);
  if (!text || words.length === 0) return [{ text, hit: false }];
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length);
  const re = new RegExp(`(${esc.join('|')})`, 'giu');
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), hit: false });
    out.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}
