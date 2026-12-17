// OWNER: S15 library-quickfind. Folders + recent notes shared by the sidebar, the library page
// and quick find, plus the note/folder actions they all use (create, delete with undo, move).
import { createStore } from '../lib/store';
import { api, ApiError } from '../lib/api';
import { navigate } from '../lib/router';
import { newId } from '../lib/ids';
import { noteSession } from '../state/noteSession';
import { PAGES, type NoteCreate } from '../../../shared/api';
import type { Folder, NoteSummary } from '../../../shared/types';
import { showToast } from '../sidebar/toast';
import { findFolder } from '../sidebar/parseQuickFind';

export const RECENT_COUNT = 10;
export const MAX_FOLDER_NAME = 80;

export interface LibraryState {
  folders: Folder[];
  recent: NoteSummary[];
  loaded: boolean;
  /** Bumped after any change to notes or folders; lists watch it to refetch. */
  version: number;
}

export const libraryStore = createStore<LibraryState>({ folders: [], recent: [], loaded: false, version: 0 });

export const sortFolders = (list: Folder[]): Folder[] =>
  [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.createdAt - b.createdAt);

export const displayTitle = (t: string | null | undefined): string => (t && t.trim() ? t.trim() : 'Untitled');

const message = (e: unknown, fallback: string) => (e instanceof ApiError && e.status !== 500 && e.message ? e.message : fallback);

let refreshing: Promise<void> | null = null;

/** Reload folders and the newest notes. Concurrent calls share one request. */
export function refreshLibrary(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const [f, n] = await Promise.all([api.folders(), api.notes({ sort: 'edited', limit: RECENT_COUNT })]);
      libraryStore.patch({ folders: sortFolders(f.folders), recent: n.notes, loaded: true });
    } catch {
      libraryStore.patch({ loaded: true });
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Tell every list that notes changed (they refetch), and refresh the sidebar data. */
export function bumpLibrary(): void {
  libraryStore.set((s) => ({ ...s, version: s.version + 1 }));
  void refreshLibrary();
}

// ---------- notes ----------

/** Create a note and open it. Returns the new id, or null (with a toast) on failure. */
export async function createNoteAndOpen(body: NoteCreate = {}): Promise<string | null> {
  const id = body.id ?? newId();
  try {
    const res = await api.createNote({ ...body, id });
    bumpLibrary();
    navigate(PAGES.note(res.note.id));
    return res.note.id;
  } catch (e) {
    showToast({ message: message(e, 'That note could not be created. Try again in a moment.') });
    return null;
  }
}

/** Soft-delete a note and offer Undo for five seconds. Leaves the page if it was open. */
export async function deleteNoteWithUndo(note: { id: string; title: string }): Promise<boolean> {
  const wasOpen = noteSession.get().noteId === note.id;
  // Optimistic: drop it from the recent list right away.
  const before = libraryStore.get().recent;
  libraryStore.patch({ recent: before.filter((n) => n.id !== note.id) });
  try {
    await api.deleteNote(note.id);
  } catch (e) {
    libraryStore.patch({ recent: before });
    showToast({ message: message(e, 'That note could not be deleted.') });
    return false;
  }
  if (wasOpen) navigate(PAGES.library);
  bumpLibrary();
  showToast({
    message: `Deleted “${displayTitle(note.title)}”`,
    actionLabel: 'Undo',
    onAction: async () => {
      try {
        await api.restoreNote(note.id);
        bumpLibrary();
        if (wasOpen) navigate(PAGES.note(note.id));
      } catch {
        showToast({ message: 'That note could not be brought back.' });
      }
    },
  });
  return true;
}

export async function moveNoteToFolder(noteId: string, folderId: string | null): Promise<boolean> {
  try {
    const res = await api.patchNote(noteId, { folderId });
    const s = noteSession.get();
    if (s.noteId === noteId && s.meta) noteSession.patch({ meta: { ...s.meta, folderId: res.note.folderId } });
    bumpLibrary();
    const f = folderId ? libraryStore.get().folders.find((x) => x.id === folderId) : null;
    showToast({ message: f ? `Moved to ${f.name}` : 'Moved out of its folder' });
    return true;
  } catch (e) {
    showToast({ message: message(e, 'That note could not be moved.') });
    return false;
  }
}

// ---------- folders ----------

/** Validate a folder name; returns an error message or null. */
export function folderNameError(name: string, folders: Folder[], exceptId?: string): string | null {
  const n = name.trim();
  if (!n) return 'Give the folder a name.';
  if (n.length > MAX_FOLDER_NAME) return `Keep it under ${MAX_FOLDER_NAME} characters.`;
  if (n.includes('/')) return 'Folder names can’t contain “/”.';
  const clash = findFolder(folders, n);
  if (clash && clash.id !== exceptId) return 'You already have a folder with that name.';
  return null;
}

export async function createFolder(name: string): Promise<Folder | null> {
  const { folders } = libraryStore.get();
  const err = folderNameError(name, folders);
  if (err) {
    showToast({ message: err });
    return null;
  }
  const sortOrder = folders.reduce((m, f) => Math.max(m, f.sortOrder), -1) + 1;
  try {
    const res = await api.createFolder({ name: name.trim() });
    let folder = res.folder;
    // Put it last, whatever default order the server chose.
    if (folder.sortOrder < sortOrder) {
      folder = { ...folder, sortOrder };
      api.patchFolder(folder.id, { sortOrder }).catch(() => undefined);
    }
    libraryStore.patch({ folders: sortFolders([...libraryStore.get().folders.filter((f) => f.id !== folder.id), folder]) });
    return folder;
  } catch (e) {
    showToast({ message: message(e, 'That folder could not be created.') });
    return null;
  }
}

export async function renameFolder(id: string, name: string): Promise<boolean> {
  const { folders } = libraryStore.get();
  const err = folderNameError(name, folders, id);
  if (err) {
    showToast({ message: err });
    return false;
  }
  const prev = folders;
  libraryStore.patch({ folders: sortFolders(folders.map((f) => (f.id === id ? { ...f, name: name.trim() } : f))) });
  try {
    await api.patchFolder(id, { name: name.trim() });
    return true;
  } catch (e) {
    libraryStore.patch({ folders: prev });
    showToast({ message: message(e, 'That folder could not be renamed.') });
    return false;
  }
}

/** Delete a folder. Its notes stay, with no folder (server contract). */
export async function deleteFolder(id: string): Promise<boolean> {
  const prev = libraryStore.get().folders;
  const f = prev.find((x) => x.id === id);
  libraryStore.patch({ folders: prev.filter((x) => x.id !== id) });
  try {
    await api.deleteFolder(id);
    bumpLibrary();
    showToast({ message: f ? `Folder “${f.name}” removed. Its notes are kept.` : 'Folder removed.' });
    return true;
  } catch (e) {
    libraryStore.patch({ folders: prev });
    showToast({ message: message(e, 'That folder could not be removed.') });
    return false;
  }
}

/** New order after moving `id` by `delta` places (pure; exported for tests). */
export function reorderFolders(folders: Folder[], id: string, delta: number): Folder[] {
  const list = sortFolders(folders);
  const i = list.findIndex((f) => f.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(i, 1);
  next.splice(j, 0, moved);
  return next.map((f, k) => ({ ...f, sortOrder: k }));
}

/** Move a folder up (-1) or down (+1). Only folders whose order changed are saved. */
export async function moveFolder(id: string, delta: number): Promise<void> {
  const prev = libraryStore.get().folders;
  const next = reorderFolders(prev, id, delta);
  const before = new Map(prev.map((f) => [f.id, f.sortOrder]));
  libraryStore.patch({ folders: next });
  try {
    await Promise.all(next.filter((f) => before.get(f.id) !== f.sortOrder).map((f) => api.patchFolder(f.id, { sortOrder: f.sortOrder })));
  } catch (e) {
    libraryStore.patch({ folders: prev });
    showToast({ message: message(e, 'The new order could not be saved.') });
  }
}
