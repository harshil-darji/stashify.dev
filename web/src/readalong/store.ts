// OWNER: S08 readalong-client. Read-along UI state for the open note: progress through the queue,
// the calm offline state, and the "settled" undo toast. Drives noteSession.reading (the ink dot).
import { createStore } from '../lib/store';
import { noteSession } from '../state/noteSession';

export type ReadPhase =
  | 'idle'
  | 'reading' // a request is in flight
  | 'offline' // can't reach the server; retrying with backoff
  | 'retrying' // the model failed; retrying with backoff (aiNotice explains, with Details)
  | 'paused'; // limit reached or AI unavailable (aiNotice explains)

export interface ReadAlongState {
  phase: ReadPhase;
  /** Read batches finished in the current run (reset when the queue drains). */
  done: number;
  /** Read batches enqueued in the current run. "Reading <done+1> of <total>" shows when total > 1. */
  total: number;
  /** A thread that auto-resolved; offers Undo for a few seconds. */
  undo: { thoughtId: string; until: number } | null;
}

export const initialReadAlong: ReadAlongState = { phase: 'idle', done: 0, total: 0, undo: null };

export const readAlongStore = createStore<ReadAlongState>({ ...initialReadAlong });

let activeCalls = 0;
let engineBusy = false;

function syncReading(): void {
  const reading = engineBusy || activeCalls > 0;
  if (noteSession.get().reading !== reading) noteSession.patch({ reading });
}

/** The read-along queue has (or no longer has) a request in flight. */
export function setEngineBusy(busy: boolean): void {
  engineBusy = busy;
  syncReading();
}

/** A user-initiated call (ask, reply, sketch) started. Returns a function that ends it (idempotent). */
export function beginAiActivity(): () => void {
  activeCalls++;
  syncReading();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeCalls = Math.max(0, activeCalls - 1);
    syncReading();
  };
}

/** Test/reset hook: forget every in-flight marker. */
export function resetReadAlongState(): void {
  activeCalls = 0;
  engineBusy = false;
  readAlongStore.set({ ...initialReadAlong });
}

// ---- the engine of the open note, so the indicator's Stop button can reach it ----
interface Stoppable { stop(): void }
let current: Stoppable | null = null;
export function setCurrentEngine(e: Stoppable | null): void {
  current = e;
}
/** "Stop": clear the read queue of the open note (the request in flight still lands). */
export function stopReading(): void {
  current?.stop();
}
