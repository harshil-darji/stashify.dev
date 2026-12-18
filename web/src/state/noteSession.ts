// OWNER: S19 app-shell (planner contract, frozen exports; add optional fields only and report).
// State of the ONE note currently open. Every note-level feature reads/writes here:
//   S03 sync      -> saveStatus
//   S06 editor    -> editor (set on create, null on destroy)
//   S07 anchoring -> anchors, detached
//   S08 readalong -> thoughts (upsert/remove), reading
//   S09 threads   -> activeThoughtId, thoughts (status/pin/messages)
//   S10 header    -> meta (patch)
//   S11 chat      -> chatOpen
import type { Editor } from '@tiptap/react';
import { createStore } from '../lib/store';
import type { NoteMeta, Thought } from '../../../shared/types';
import type { AiErrorDetail } from '../../../shared/aiError';

export type SaveStatus =
  | 'idle' // nothing pending
  | 'saving' // pushing to server
  | 'saved' // server has everything
  | 'offline' // no network; changes are safe in this browser (IndexedDB)
  | 'error'; // server rejected; changes are safe in this browser, retrying

export interface AnchorRect {
  thoughtId: string;
  /** ProseMirror positions of the quote in the current doc. */
  from: number;
  to: number;
  /** Viewport-independent top offset (px) of the quote, relative to the editor column. */
  top: number;
  /** Which margin the card goes in when placement = 'both'. */
  side: 'left' | 'right';
}

export interface NoteSessionState {
  noteId: string | null;
  meta: NoteMeta | null;
  editor: Editor | null;
  saveStatus: SaveStatus;
  lastSavedAt: number | null;
  thoughts: Thought[];
  /** Positions of anchored threads (computed by S07 after each doc change). */
  anchors: Record<string, AnchorRect>;
  /** Threads whose quote is no longer in the note (hidden from the margin). */
  detached: string[];
  activeThoughtId: string | null;
  /** A read/ask request is in flight (drives the quiet "reading…" ink dot). */
  reading: boolean;
  chatOpen: boolean;
  /** Message shown when AI is limited/unavailable; writing is never blocked. */
  aiNotice: string | null;
  /** What went wrong behind `aiNotice`, for its "Details" popover (model failures only). */
  aiNoticeDetail: AiErrorDetail | null;
}

export const initialNoteSession: NoteSessionState = {
  noteId: null,
  meta: null,
  editor: null,
  saveStatus: 'idle',
  lastSavedAt: null,
  thoughts: [],
  anchors: {},
  detached: [],
  activeThoughtId: null,
  reading: false,
  chatOpen: false,
  aiNotice: null,
  aiNoticeDetail: null,
};

export const noteSession = createStore<NoteSessionState>({ ...initialNoteSession });

/** Insert or replace threads by id (keeps order by createdAt). */
export function upsertThoughts(list: Thought[]): void {
  noteSession.set((s) => {
    const by = new Map(s.thoughts.map((t) => [t.id, t]));
    for (const t of list) by.set(t.id, t);
    return { ...s, thoughts: [...by.values()].sort((a, b) => a.createdAt - b.createdAt) };
  });
}

export function removeThought(id: string): void {
  noteSession.set((s) => ({
    ...s,
    thoughts: s.thoughts.filter((t) => t.id !== id),
    activeThoughtId: s.activeThoughtId === id ? null : s.activeThoughtId,
  }));
}

export function setActiveThought(id: string | null): void {
  noteSession.patch({ activeThoughtId: id });
}
