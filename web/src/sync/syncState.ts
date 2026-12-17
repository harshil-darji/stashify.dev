// OWNER: S03 notes-sync. Detailed sync state of the open note, for SaveStatus (noteSession only
// carries saveStatus + lastSavedAt). Kept separate so the frozen noteSession shape stays as is.
import { createStore } from '../lib/store';
import type { SaveStatus } from '../state/noteSession';

export type SyncProblem = 'server' | 'too_large' | 'signed_out' | null;

export interface SyncInfo {
  noteId: string | null;
  status: SaveStatus;
  lastSavedAt: number | null;
  /** There are edits the server doesn't have yet. */
  unsynced: boolean;
  /** The note was deleted elsewhere (sync answered 404). Local edits are kept. */
  deleted: boolean;
  /** Edits are being kept in this browser (IndexedDB works). */
  localOk: boolean;
  problem: SyncProblem;
  /** When the next automatic retry happens (epoch ms), if one is scheduled. */
  retryAt: number | null;
}

export const initialSyncInfo: SyncInfo = {
  noteId: null,
  status: 'idle',
  lastSavedAt: null,
  unsynced: false,
  deleted: false,
  localOk: true,
  problem: null,
  retryAt: null,
};

export const syncStore = createStore<SyncInfo>({ ...initialSyncInfo });

/** Actions SaveStatus can trigger on the open note's doc. */
export interface SyncControls {
  noteId: string;
  retry(): void;
  restore(): Promise<boolean>;
}

let controls: SyncControls | null = null;
export const setSyncControls = (c: SyncControls | null): void => { controls = c; };
export const getSyncControls = (): SyncControls | null => controls;
