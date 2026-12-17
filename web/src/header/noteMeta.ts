// OWNER: S10 note-header. Optimistic, per-field note meta updates (PATCH /api/notes/:id).
//
// The value shown is: base meta (noteSession.meta when it is this note, else the prop)
// overlaid with this module's per-note overrides. An override is written before the request
// (optimistic) and dropped once the server confirms it AND noteSession holds this note (so the
// confirmed value lives there). A failed request rolls the field back, unless a newer change
// to the same field is already on its way.
import { api } from '../lib/api';
import { createStore, useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import type { NotePatch } from '../../../shared/api';
import type { NoteMeta } from '../../../shared/types';

type Overrides = Record<string, Partial<NoteMeta>>;

export const metaOverrides = createStore<{ byNote: Overrides; error: string | null }>({ byNote: {}, error: null });

const seq = new Map<string, number>(); // `${noteId}:${field}` -> latest request number
let counter = 0;

function setOverride(noteId: string, patch: Partial<NoteMeta>): void {
  metaOverrides.set((s) => ({ ...s, byNote: { ...s.byNote, [noteId]: { ...s.byNote[noteId], ...patch } } }));
}

function dropOverride(noteId: string, keys: string[]): void {
  metaOverrides.set((s) => {
    const cur = { ...s.byNote[noteId] } as Record<string, unknown>;
    for (const k of keys) delete cur[k];
    return { ...s, byNote: { ...s.byNote, [noteId]: cur as Partial<NoteMeta> } };
  });
}

function patchSessionMeta(noteId: string, patch: Partial<NoteMeta>): boolean {
  const meta = noteSession.get().meta;
  if (!meta || meta.id !== noteId) return false;
  noteSession.patch({ meta: { ...meta, ...patch } });
  return true;
}

/** Live meta for the header (re-renders on session or override change). */
export function useNoteMeta(note: NoteMeta): NoteMeta {
  const sessionMeta = useStore(noteSession, (s) => s.meta);
  const over = useStore(metaOverrides, (s) => s.byNote[note.id]);
  const base = sessionMeta && sessionMeta.id === note.id ? sessionMeta : note;
  return over ? { ...base, ...over } : base;
}

export function useMetaError(): string | null {
  return useStore(metaOverrides, (s) => s.error);
}

export function clearMetaError(): void {
  metaOverrides.patch({ error: null });
}

/** Apply a patch now, persist it, roll back on failure. Resolves to whether the server took it. */
export async function updateNoteMeta(noteId: string, patch: NotePatch, previous: Partial<NoteMeta>): Promise<boolean> {
  const keys = Object.keys(patch) as (keyof NotePatch)[];
  const mine = new Map<string, number>();
  for (const k of keys) {
    counter += 1;
    seq.set(`${noteId}:${k}`, counter);
    mine.set(k, counter);
  }
  const isLatest = (k: string) => seq.get(`${noteId}:${k}`) === mine.get(k);

  setOverride(noteId, patch as Partial<NoteMeta>);
  patchSessionMeta(noteId, patch as Partial<NoteMeta>);
  metaOverrides.patch({ error: null });

  try {
    const res = await api.patchNote(noteId, patch);
    const confirmed: Record<string, unknown> = {};
    for (const k of keys) if (isLatest(k)) confirmed[k] = (res.note as unknown as Record<string, unknown>)[k];
    const live = Object.keys(confirmed);
    if (live.length) {
      const inSession = patchSessionMeta(noteId, confirmed as Partial<NoteMeta>);
      if (inSession) dropOverride(noteId, live);
      else setOverride(noteId, confirmed as Partial<NoteMeta>);
    }
    return true;
  } catch {
    const back: Record<string, unknown> = {};
    for (const k of keys) if (isLatest(k)) back[k] = (previous as Record<string, unknown>)[k];
    const live = Object.keys(back);
    if (live.length) {
      setOverride(noteId, back as Partial<NoteMeta>);
      patchSessionMeta(noteId, back as Partial<NoteMeta>);
    }
    metaOverrides.patch({ error: 'save' });
    return false;
  }
}

/** Test helper. */
export function resetNoteMetaOverrides(): void {
  seq.clear();
  metaOverrides.set({ byNote: {}, error: null });
}
