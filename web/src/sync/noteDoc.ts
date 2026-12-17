// OWNER: S03 notes-sync. Frozen exports: openNoteDoc, NoteDoc, YDoc.
// One Y.Doc per open note: persisted in IndexedDB (y-indexeddb), live across tabs of this
// browser (BroadcastChannel), synced to the server with POST /api/notes/:id/sync
// (state-vector diff, debounced 400ms after local change, every 4s while visible, on focus,
// on 'online'). Writes noteSession.saveStatus. Never drops local edits.
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { api, ApiError } from '../lib/api';
import { noteSession, type SaveStatus } from '../state/noteSession';
import { STORAGE_PREFIX } from '../../../shared/brand';
import type { SyncRequest, SyncResponse } from '../../../shared/api';
import { initialSyncInfo, setSyncControls, getSyncControls, syncStore, type SyncInfo, type SyncProblem } from './syncState';

export type YDoc = Y.Doc;

export interface NoteDoc {
  noteId: string;
  ydoc: YDoc;
  /** Resolves once local IndexedDB state is loaded (editor may mount after this). */
  whenLocalReady: Promise<void>;
  /** Push now (e.g. before navigation). Resolves true when the server has everything. */
  flush(): Promise<boolean>;
  destroy(): void;
  /** S03 addition: true while this browser holds edits the server doesn't have. */
  hasUnsyncedChanges?(): boolean;
}

/** Transaction origins: updates from the server and from other tabs. */
export const ORIGIN_SERVER = 'server';
export const ORIGIN_BC = 'bc';

/** S03 addition to SyncResponse (see server/notes/sync.ts): the server's vector after the merge. */
export interface SyncResult extends SyncResponse { stateVector?: string }

export interface NoteDocOptions {
  /** Defaults to api.sync. Tests inject a fake transport. */
  sync?: (noteId: string, body: SyncRequest) => Promise<SyncResult>;
  /** Debounce after a local change (ms). Default 400. */
  debounceMs?: number;
  /** Pull interval while the page is visible (ms). Default 4000. */
  pollMs?: number;
  /** First retry delay after a failure (ms); doubles up to maxRetryMs. Default 2000. */
  retryBaseMs?: number;
  maxRetryMs?: number;
  /** Max wait for IndexedDB before letting the editor mount anyway (ms). Default 3000. */
  localTimeoutMs?: number;
  /** Turn off IndexedDB / BroadcastChannel (tests). Both default to on when the browser has them. */
  persist?: boolean;
  broadcast?: boolean;
}

export interface LiveNoteDoc extends NoteDoc {
  hasUnsyncedChanges(): boolean;
  /** Sync now (resets the retry backoff). */
  syncNow(): Promise<boolean>;
  /** Undo a delete made elsewhere, then resume syncing. */
  restore(): Promise<boolean>;
  readonly status: SaveStatus;
}

// ---------- helpers ----------

export function toBase64(u: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u.length; i += CHUNK) s += String.fromCharCode(...u.subarray(i, i + CHUNK));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** True when `local` has anything `server` hasn't seen. */
export function stateVectorAhead(local: Uint8Array, server: Uint8Array): boolean {
  const l = Y.decodeStateVector(local);
  const s = Y.decodeStateVector(server);
  for (const [client, clock] of l) if (clock > (s.get(client) ?? 0)) return true;
  return false;
}

const hasWindow = typeof window !== 'undefined';
const isNetworkError = (e: unknown) => !(e instanceof ApiError) && (e instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false));

// ---------- openNoteDoc ----------

/** `initialState` = base64 full update from GET /api/notes/:id (merged into the local doc). */
export function openNoteDoc(noteId: string, initialState: string | null, opts: NoteDocOptions = {}): LiveNoteDoc {
  const transport = opts.sync ?? ((id: string, b: SyncRequest) => api.sync(id, b) as Promise<SyncResult>);
  const debounceMs = opts.debounceMs ?? 400;
  const pollMs = opts.pollMs ?? 4000;
  const retryBaseMs = opts.retryBaseMs ?? 2000;
  const maxRetryMs = opts.maxRetryMs ?? 30_000;
  const localTimeoutMs = opts.localTimeoutMs ?? 3000;
  const name = `${STORAGE_PREFIX}:note:${noteId}`;

  const ydoc = new Y.Doc();
  let serverSV: Uint8Array = new Uint8Array([0]);
  let initial: Uint8Array | null = null;
  if (initialState) {
    try {
      initial = fromBase64(initialState);
      serverSV = Y.encodeStateVectorFromUpdate(initial);
    } catch {
      initial = null; // a broken initial state just means we pull everything on the first sync
    }
  }

  let localSeq = 0; // bumps on every update the server may not have
  let syncedSeq = 0;
  let destroyed = false;
  let deleted = false;
  let ready = false;
  let inflight: Promise<boolean> | null = null;
  let again = false;
  let backoff = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let status: SaveStatus = 'idle';
  let localOk = true;

  // ---- status ----
  const publish = (p: Partial<SyncInfo>) => {
    const owner = getSyncControls();
    if (owner && owner.noteId !== noteId) return; // another note took over the indicator
    const cur = syncStore.get();
    syncStore.set({ ...(cur.noteId === noteId ? cur : initialSyncInfo), noteId, localOk, ...p });
    const ns = noteSession.get();
    if (ns.noteId === noteId || ns.noteId === null) {
      const s = syncStore.get();
      if (ns.saveStatus !== s.status || ns.lastSavedAt !== s.lastSavedAt) noteSession.patch({ saveStatus: s.status, lastSavedAt: s.lastSavedAt });
    }
  };
  const setStatus = (s: SaveStatus, extra: Partial<SyncInfo> = {}) => {
    status = s;
    publish({ status: s, unsynced: unsynced(), ...extra });
  };

  const unsynced = (): boolean => {
    if (destroyed) return false;
    return localSeq !== syncedSeq || stateVectorAhead(Y.encodeStateVector(ydoc), serverSV);
  };

  // ---- persistence (IndexedDB) ----
  let persistence: IndexeddbPersistence | null = null;
  const wantPersist = (opts.persist ?? true) && typeof indexedDB !== 'undefined';
  if (wantPersist) {
    try {
      persistence = new IndexeddbPersistence(name, ydoc);
      (persistence as unknown as { _db: Promise<unknown> })._db.catch(() => { localOk = false; publish({}); });
    } catch {
      persistence = null;
    }
  }
  if (!persistence) localOk = false;

  // ---- other tabs (BroadcastChannel) ----
  let channel: BroadcastChannel | null = null;
  if ((opts.broadcast ?? true) && typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(name);
      channel.onmessage = (ev: MessageEvent) => {
        if (destroyed) return;
        const msg = ev.data as { type?: string; update?: Uint8Array; sv?: Uint8Array };
        try {
          if (msg?.type === 'update' && msg.update) Y.applyUpdate(ydoc, new Uint8Array(msg.update), ORIGIN_BC);
          else if (msg?.type === 'hello' && msg.sv) {
            const diff = Y.encodeStateAsUpdate(ydoc, new Uint8Array(msg.sv));
            if (diff.byteLength > 2) channel?.postMessage({ type: 'update', update: diff });
          }
        } catch {
          // a malformed message from another tab never breaks this one
        }
      };
    } catch {
      channel = null;
    }
  }

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (destroyed) return;
    if (origin !== ORIGIN_BC && channel) {
      try { channel.postMessage({ type: 'update', update }); } catch { /* channel closed */ }
    }
    if (origin === ORIGIN_SERVER) return;
    localSeq += 1;
    if (status === 'saved' || status === 'idle') setStatus('saving');
    else publish({ unsynced: true });
    // While a retry is pending (offline / server trouble) typing doesn't hammer the network;
    // the retry timer, 'online' and focus bring the edits up.
    if (ready && !deleted && !retryTimer) schedule(debounceMs);
  };
  ydoc.on('update', onUpdate);

  // ---- sync ----
  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const schedule = (ms: number) => {
    if (destroyed || deleted) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { debounceTimer = null; void runSync(); }, ms);
  };
  const scheduleRetry = () => {
    backoff = backoff ? Math.min(maxRetryMs, backoff * 2) : retryBaseMs;
    clearRetry();
    const at = Date.now() + backoff;
    retryTimer = setTimeout(() => { retryTimer = null; void runSync(); }, backoff);
    publish({ retryAt: at });
  };

  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.status === 404) {
      deleted = true;
      clearRetry();
      setStatus('error', { deleted: true, problem: null, retryAt: null });
      return;
    }
    let problem: SyncProblem = 'server';
    let s: SaveStatus = 'error';
    if (isNetworkError(e)) { s = 'offline'; problem = null; }
    else if (e instanceof ApiError && e.status === 413) problem = 'too_large';
    else if (e instanceof ApiError && e.status === 401) problem = 'signed_out';
    setStatus(s, { problem });
    scheduleRetry();
  };

  const syncOnce = async (): Promise<boolean> => {
    if (destroyed || deleted) return false;
    const seq = localSeq;
    const sentSV = Y.encodeStateVector(ydoc);
    const pushing = unsynced();
    const body: SyncRequest = {
      update: pushing ? toBase64(Y.encodeStateAsUpdate(ydoc, serverSV)) : null,
      stateVector: toBase64(sentSV),
    };
    if (pushing && status !== 'offline' && status !== 'error') setStatus('saving');
    try {
      const res = await transport(noteId, body);
      if (destroyed) return false;
      if (res.update) Y.applyUpdate(ydoc, fromBase64(res.update), ORIGIN_SERVER);
      serverSV = res.stateVector ? fromBase64(res.stateVector) : sentSV;
      if (seq > syncedSeq) syncedSeq = seq;
      backoff = 0;
      clearRetry();
      const ns = noteSession.get();
      if (ns.noteId === noteId && ns.meta && res.note) {
        const { revision, title, updatedAt } = res.note;
        if (ns.meta.revision !== revision || ns.meta.title !== title || ns.meta.updatedAt !== updatedAt) {
          noteSession.patch({ meta: { ...ns.meta, revision, title, updatedAt } });
        }
      }
      if (unsynced()) {
        // more edits arrived while this request was in flight
        setStatus('saving', { problem: null, retryAt: null });
        again = true;
        return false;
      }
      const wasSaved = status === 'saved';
      if (pushing || !wasSaved) setStatus('saved', { lastSavedAt: Date.now(), problem: null, retryAt: null, deleted: false });
      return true;
    } catch (e) {
      if (destroyed) return false;
      failed(e);
      return false;
    }
  };

  /** Single-flight: a sync requested while one runs is folded into one follow-up run. */
  const runSync = (): Promise<boolean> => {
    if (inflight) {
      again = true;
      return inflight;
    }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    inflight = (async () => {
      let ok = await syncOnce();
      let rounds = 1;
      while (again && !destroyed && !deleted && !retryTimer && rounds < 4) {
        again = false;
        rounds += 1;
        ok = await syncOnce();
      }
      if (again && !retryTimer) schedule(debounceMs); // never spin: hand the rest to the debounce
      again = false;
      return ok;
    })().finally(() => { inflight = null; });
    return inflight;
  };

  const syncNow = (): Promise<boolean> => {
    backoff = 0;
    clearRetry();
    return runSync();
  };

  const flush = async (): Promise<boolean> => {
    await whenLocalReady;
    if (destroyed || deleted) return !unsynced();
    if (inflight) await inflight;
    const ok = await syncNow();
    return ok && !unsynced();
  };

  // ---- browser events ----
  const onFocus = () => { if (ready) void syncNow(); };
  const onOnline = () => { if (ready) void syncNow(); };
  const onOffline = () => { if (unsynced()) setStatus('offline', { problem: null }); };
  const onVisibility = () => {
    if (!ready || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') void syncNow();
    else if (unsynced()) void runSync();
  };
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!unsynced()) return;
    e.preventDefault();
    e.returnValue = ''; // legacy browsers need a value to show the prompt
  };
  const onPageHide = () => {
    // Best effort last push. The edits are in IndexedDB either way and go up on the next open.
    if (!unsynced() || deleted) return;
    try {
      const body = JSON.stringify({ update: toBase64(Y.encodeStateAsUpdate(ydoc, serverSV)), stateVector: toBase64(Y.encodeStateVector(ydoc)) });
      if (body.length < 60_000 && typeof fetch === 'function') {
        void fetch(`/api/notes/${encodeURIComponent(noteId)}/sync`, {
          method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body,
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  };
  if (hasWindow) {
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  }

  // ---- local load, then first sync ----
  const whenLocalReady: Promise<void> = (async () => {
    if (persistence) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), localTimeoutMs); });
      const loaded = persistence.whenSynced.then(() => 'ok' as const, () => 'fail' as const);
      const outcome = await Promise.race([loaded, timedOut]);
      if (timer) clearTimeout(timer);
      if (outcome !== 'ok') localOk = false;
    }
    if (destroyed) return;
    if (initial) {
      try { Y.applyUpdate(ydoc, initial, ORIGIN_SERVER); } catch { /* pull on first sync instead */ }
    }
    ready = true;
    if (channel) {
      try { channel.postMessage({ type: 'hello', sv: Y.encodeStateVector(ydoc) }); } catch { /* closed */ }
    }
    publish({ unsynced: unsynced() });
    // Unsynced edits restored from IndexedDB are pushed now: the diff against the server's
    // vector includes them.
    void runSync();
    pollTimer = setInterval(() => {
      if (destroyed || deleted || retryTimer || inflight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void runSync();
    }, pollMs);
  })();

  const controls = {
    noteId,
    retry: () => { void syncNow(); },
    restore: async () => {
      try {
        await api.restoreNote(noteId);
      } catch {
        return false;
      }
      deleted = false;
      setStatus(unsynced() ? 'saving' : 'idle', { deleted: false, problem: null });
      return syncNow();
    },
  };
  setSyncControls(controls);
  syncStore.set({ ...initialSyncInfo, noteId, localOk });

  const destroy = () => {
    if (destroyed) return;
    // Last push of anything pending (the doc is encoded now, before it is destroyed).
    if (ready && !deleted && unsynced()) {
      try {
        const body: SyncRequest = { update: toBase64(Y.encodeStateAsUpdate(ydoc, serverSV)), stateVector: toBase64(Y.encodeStateVector(ydoc)) };
        void transport(noteId, body).catch(() => {});
      } catch { /* ignore */ }
    }
    destroyed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    clearRetry();
    if (pollTimer) clearInterval(pollTimer);
    if (hasWindow) {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    }
    ydoc.off('update', onUpdate);
    if (channel) { try { channel.close(); } catch { /* ignore */ } channel = null; }
    if (persistence) void persistence.destroy().catch(() => {});
    if (getSyncControls() === controls) {
      setSyncControls(null);
      syncStore.set({ ...initialSyncInfo });
    }
    ydoc.destroy();
  };

  return {
    noteId,
    ydoc,
    whenLocalReady,
    flush,
    destroy,
    hasUnsyncedChanges: unsynced,
    syncNow,
    restore: controls.restore,
    get status() { return status; },
  };
}
