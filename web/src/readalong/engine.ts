// OWNER: S08 readalong-client. The read-along loop (PLAN.md section 6), framework-free so it can be
// driven by a headless editor in tests.
//
//  local edit  -> mark the changed textblocks dirty (by block id) -> restart the idle timer
//  idle        -> (caret in a code block? wait until it leaves)
//                 dirty blocks: "<AI_CALL_NAME>, ..." sentences become ANSWER jobs (any mode);
//                 in "reads along" mode the rest (changed, >= 4 words) are chunked into READ jobs
//  worker      -> one request in flight, FIFO (answers jump the line), progress "Reading n of m"
//  results     -> threads whose sentence was deleted mid-request are dropped and deleted
//  failures    -> 429/503: pause + one calm notice; offline/5xx: back off 2s..30s and retry;
//                 nothing ever throws into the editor
import type { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import {
  AddMarkStep, AddNodeMarkStep, AttrStep, DocAttrStep, RemoveMarkStep, RemoveNodeMarkStep, ReplaceAroundStep, type Step,
} from '@tiptap/pm/transform';
import { isChangeOrigin } from '@tiptap/extension-collaboration';
import type { AiResponse, ReadRequest, TargetBlock } from '../../../shared/ai';
import { MAX_TARGET_BLOCKS, MAX_TARGET_CHARS } from '../../../shared/ai';
import { findInvocations } from '../../../shared/brand';
import { normalizeQuote, splitSentences } from '../../../shared/anchor';
import { BLOCK_ID_ATTR } from '../../../shared/doc';
import { STORAGE_PREFIX } from '../../../shared/brand';
import { DEFAULT_PREFS, READ_IDLE_MS, type NoteMeta, type Prefs } from '../../../shared/types';
import { docBlocks, docText, type DocBlock } from '../editor/docText';
import { newId } from '../lib/ids';
import { noteSession } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { speakText } from '../voice/speak';
import { callAi } from '../ai/client';
import { answerInvocation, keepIfQuoteAlive } from '../ai/actions';
import { classifyAiError, clearAiNotice, showAiNotice, NOTICE_READ_GAVE_UP, NOTICE_READ_RETRY, type AiFailure } from '../ai/errors';
import { imageIdsAround, isTextblockNode, noteTitle, userTimeZone } from '../ai/context';
import { buildBatches, hashText, MIN_READ_WORDS, wordCount } from './batch';
import { readAlongStore, setEngineBusy } from './store';

/** Backoff for network / 5xx failures. */
export const BACKOFF_START_MS = 2000;
export const BACKOFF_MAX_MS = 30_000;
/** After a 429 or 503 the loop rests this long before trying again (typing never waits). */
export const PAUSE_MS = 60_000;
/** A 5xx batch is dropped after this many tries (a network failure retries until back online). */
export const MAX_SERVER_ATTEMPTS = 4;

/**
 * Steps that can't change any block's text: attribute changes (block ids from UniqueID), marks
 * (bold, links, ink colours) and structural wraps/lifts/type changes (setNodeMarkup, blockquote).
 */
function changesText(step: Step | undefined): boolean {
  if (!step) return true;
  if (
    step instanceof AttrStep || step instanceof DocAttrStep || step instanceof AddMarkStep || step instanceof RemoveMarkStep ||
    step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep
  ) return false;
  return !(step instanceof ReplaceAroundStep && (step as unknown as { structure?: boolean }).structure);
}

const TERMINAL_RE = /[.!?…。！？]["'”’)\]]*\s*$/;

type ReadJob = {
  kind: 'read';
  targets: TargetBlock[];
  /** blockId -> hash marked as read at enqueue time. */
  hashes: Record<string, string>;
  /** blockId -> what lastRead held before (restored if the job is dropped). */
  prev: Record<string, string | undefined>;
  attempts: number;
};
type AnswerJob = { kind: 'answer'; blockId: string; sentence: string; key: string; attempts: number };
type Job = ReadJob | AnswerJob;

export interface EngineDeps {
  callAi: (req: ReadRequest) => Promise<AiResponse>;
  getPrefs: () => Prefs;
  aiEnabled: () => boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  speak: (text: string) => unknown;
  now: () => number;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

const defaultDeps = (): EngineDeps => ({
  callAi: (req) => callAi(req),
  getPrefs: () => sessionStore.get().prefs ?? DEFAULT_PREFS,
  aiEnabled: () => sessionStore.get().ai?.enabled !== false,
  storage: defaultStorage(),
  speak: (text) => speakText(text),
  now: () => Date.now(),
});

export const readStorageKey = (noteId: string): string => `${STORAGE_PREFIX}:read:${noteId}`;

export class ReadAlongEngine {
  readonly noteId: string;
  private meta: NoteMeta;
  private deps: EngineDeps;
  private dirty = new Set<string>();
  private lastRead: Record<string, string> = {};
  private queue: Job[] = [];
  private inFlight: Job | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private backoff = 0;
  private pausedUntil = 0;
  private waitingForCode = false;
  private destroyed = false;
  private notice: string | null = null;
  /** Invocation sentences already answered or queued (normalised). */
  private answered = new Set<string>();

  constructor(private editor: Editor, meta: NoteMeta, deps: Partial<EngineDeps> = {}) {
    this.noteId = meta.id;
    this.meta = meta;
    this.deps = { ...defaultDeps(), ...deps };
    this.loadLastRead();
    editor.on('transaction', this.onTransaction);
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    readAlongStore.patch({ phase: 'idle', done: 0, total: 0 });
  }

  setMeta(meta: NoteMeta): void {
    if (meta.id !== this.noteId) return;
    const wasAuto = this.meta.readMode === 'auto';
    this.meta = meta;
    if (wasAuto && meta.readMode === 'ask') this.dropQueuedReads(); // "Only when asked": stop reading now
  }

  /** "Stop": clear the read queue. Answers the writer asked for by name still go out. */
  stop(): void {
    this.dropQueuedReads();
    this.persist();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.editor.off('transaction', this.onTransaction);
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    // Queued (never sent) reads go back to unread so a later visit can read them.
    for (const j of this.queue) if (j.kind === 'read') this.unmark(j);
    this.queue = [];
    this.persist();
    setEngineBusy(false);
    readAlongStore.patch({ phase: 'idle', done: 0, total: 0 });
  }

  // ---------------------------------------------------------------- dirty tracking

  private onTransaction = (props: { transaction: Transaction; appendedTransactions?: Transaction[] }): void => {
    try {
      if (this.destroyed) return;
      const tr = props.transaction;
      if (isChangeOrigin(tr)) return; // a remote (Yjs) change: never a reason to read
      const trs = [tr, ...(props.appendedTransactions ?? [])];
      if (trs.some((t) => t.docChanged)) {
        if (this.markDirty(trs) > 0) this.arm();
      } else if (this.waitingForCode && !this.selectionInCode()) {
        this.waitingForCode = false;
        this.arm();
      }
    } catch {
      /* the editor must never see an error from the read-along loop */
    }
  };

  /** Mark the textblocks touched by text-changing steps. Returns how many such steps there were. */
  private markDirty(trs: Transaction[]): number {
    const doc = this.editor.state.doc;
    const size = doc.content.size;
    const ranges: [number, number][] = [];
    let relevant = 0;
    trs.forEach((tr, i) => {
      const maps = tr.mapping.maps;
      maps.forEach((map, j) => {
        if (!changesText(tr.steps[j])) return;
        relevant++;
        map.forEach((_os, _oe, start, end) => {
          let from = start;
          let to = end;
          for (let k = j + 1; k < maps.length; k++) {
            from = maps[k].map(from, -1);
            to = maps[k].map(to, 1);
          }
          for (let t = i + 1; t < trs.length; t++) {
            from = trs[t].mapping.map(from, -1);
            to = trs[t].mapping.map(to, 1);
          }
          ranges.push([from, to]);
        });
      });
    });
    for (const [a, b] of ranges) {
      const from = Math.max(0, Math.min(a, size));
      const to = Math.min(size, Math.max(b, from + 1));
      if (from >= to) continue;
      doc.nodesBetween(from, to, (node) => {
        if (isTextblockNode(node)) {
          const id = node.attrs[BLOCK_ID_ATTR] as string | null | undefined;
          if (id) this.dirty.add(String(id));
          return false;
        }
        return true;
      });
    }
    return relevant;
  }

  private idleMs(): number {
    const pace = this.deps.getPrefs().pace;
    return READ_IDLE_MS[pace] ?? READ_IDLE_MS.regular;
  }

  private arm(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      try {
        this.onIdle();
      } catch {
        /* never surface */
      }
    }, this.idleMs());
  }

  private selectionInCode(): boolean {
    const { $from, $to } = this.editor.state.selection;
    return $from.parent.type.name === 'codeBlock' || $to.parent.type.name === 'codeBlock';
  }

  /** Offset-free check: is the caret inside this block? */
  private caretIn(block: DocBlock): boolean {
    const { $head } = this.editor.state.selection;
    for (let d = $head.depth; d > 0; d--) if ($head.before(d) === block.pos) return true;
    return false;
  }

  // ---------------------------------------------------------------- idle scan

  private onIdle(): void {
    if (this.destroyed || this.dirty.size === 0) return;
    if (this.selectionInCode()) {
      this.waitingForCode = true; // re-armed when the caret leaves the code block
      return;
    }
    // AI off, over its limit or down: keep the dirty set for later, never call.
    if (!this.deps.aiEnabled() || this.deps.now() < this.pausedUntil) return;

    const auto = this.meta.readMode === 'auto';
    const keep = new Set<string>();
    const candidates: { block: DocBlock; hash: string }[] = [];
    const answers: AnswerJob[] = [];
    const known = new Set(noteSession.get().thoughts.map((t) => normalizeQuote(t.quote)));

    for (const b of docBlocks(this.editor)) {
      if (!b.blockId || !this.dirty.has(b.blockId)) continue;
      const hash = hashText(b.text);

      // "<AI_CALL_NAME>, ..." in the text: answer it (works in both modes); skip reading this block.
      const invocations = findInvocations(b.text);
      if (invocations.length) {
        for (const inv of invocations) {
          const key = normalizeQuote(inv.sentence);
          if (this.answered.has(key) || known.has(key)) continue;
          const finished = TERMINAL_RE.test(inv.sentence) || !this.caretIn(b) || !this.isLastSentence(b.text, inv.sentence);
          if (!finished) {
            keep.add(b.blockId); // still being written: look again on the next pause
            continue;
          }
          this.answered.add(key);
          answers.push({ kind: 'answer', blockId: b.blockId, sentence: inv.sentence, key, attempts: 0 });
        }
        if (!keep.has(b.blockId)) this.lastRead[b.blockId] = hash;
        continue;
      }

      if (!auto) {
        this.lastRead[b.blockId] = hash; // "Only when asked": nothing to read, nothing to catch up on later
        continue;
      }
      if (this.lastRead[b.blockId] === hash) continue;
      if (wordCount(b.text) < MIN_READ_WORDS) continue; // not marked: it gets read once it grows
      candidates.push({ block: b, hash });
    }
    this.dirty = keep;

    // Answers first: the writer asked for them.
    for (let i = answers.length - 1; i >= 0; i--) this.queue.unshift(answers[i]);

    if (candidates.length) {
      const hashOf = new Map(candidates.map((c) => [c.block.blockId, c.hash]));
      // A block that changed again replaces its older, still-queued version.
      this.stripQueued(new Set(hashOf.keys()));
      const batches = buildBatches(
        candidates.map((c) => ({ blockId: c.block.blockId, text: c.block.text })),
        { maxBlocks: MAX_TARGET_BLOCKS, maxChars: MAX_TARGET_CHARS },
      );
      for (const targets of batches) {
        const hashes: Record<string, string> = {};
        const prev: Record<string, string | undefined> = {};
        for (const t of targets) {
          if (t.blockId in hashes) continue;
          hashes[t.blockId] = hashOf.get(t.blockId)!;
          prev[t.blockId] = this.lastRead[t.blockId];
          this.lastRead[t.blockId] = hashes[t.blockId];
        }
        this.queue.push({ kind: 'read', targets, hashes, prev, attempts: 0 });
      }
      readAlongStore.patch({ total: readAlongStore.get().total + batches.length });
    }
    this.persist();
    this.pump();
  }

  private isLastSentence(text: string, sentence: string): boolean {
    const all = splitSentences(text);
    return all.length > 0 && all[all.length - 1].text === sentence.trim();
  }

  // ---------------------------------------------------------------- queue

  private stripQueued(blockIds: Set<string>): void {
    let removed = 0;
    this.queue = this.queue.filter((j) => {
      if (j.kind !== 'read') return true;
      j.targets = j.targets.filter((t) => !blockIds.has(t.blockId));
      for (const id of Object.keys(j.hashes)) {
        if (blockIds.has(id)) {
          delete j.hashes[id];
          delete j.prev[id];
        }
      }
      if (j.targets.length === 0) removed++;
      return j.targets.length > 0;
    });
    if (removed) readAlongStore.patch({ total: Math.max(0, readAlongStore.get().total - removed) });
  }

  private dropQueuedReads(): void {
    const reads = this.queue.filter((j): j is ReadJob => j.kind === 'read');
    for (const j of reads) this.unmark(j);
    this.queue = this.queue.filter((j) => j.kind !== 'read');
    const s = readAlongStore.get();
    readAlongStore.patch({ total: Math.max(s.done + (this.inFlight?.kind === 'read' ? 1 : 0), 0) });
    if (!this.inFlight && this.queue.length === 0) this.settle();
  }

  /** Give a read job's blocks back to "unread" (only where nothing newer was marked since). */
  private unmark(job: ReadJob): void {
    for (const [id, h] of Object.entries(job.hashes)) {
      if (this.lastRead[id] !== h) continue;
      const p = job.prev[id];
      if (p === undefined) delete this.lastRead[id];
      else this.lastRead[id] = p;
    }
  }

  private remark(job: ReadJob): void {
    for (const [id, h] of Object.entries(job.hashes)) this.lastRead[id] = h;
  }

  private settle(): void {
    setEngineBusy(false);
    const phase = readAlongStore.get().phase;
    readAlongStore.patch({ phase: phase === 'paused' ? 'paused' : 'idle', done: 0, total: 0 });
  }

  private pump(): void {
    if (this.destroyed || this.inFlight || this.retryTimer) return;
    if (this.deps.now() < this.pausedUntil) return;
    const job = this.queue.shift();
    if (!job) {
      this.settle();
      return;
    }
    this.inFlight = job;
    setEngineBusy(true);
    readAlongStore.patch({ phase: 'reading' });
    void this.run(job).finally(() => {
      this.inFlight = null;
      if (this.destroyed) return;
      this.pump();
    });
  }

  private async run(job: Job): Promise<void> {
    if (job.kind === 'answer') return this.runAnswer(job);
    return this.runRead(job);
  }

  private stillHere(): boolean {
    if (this.destroyed || this.editor.isDestroyed) return false;
    const open = noteSession.get().noteId;
    return open === null || open === this.noteId;
  }

  private async runRead(job: ReadJob): Promise<void> {
    const editor = this.editor;
    const blocks = docBlocks(editor);
    const posOf = new Map(blocks.map((b) => [b.blockId, b.pos]));
    const imageIds = imageIdsAround(editor, job.targets.map((t) => posOf.get(t.blockId) ?? -1).filter((p) => p >= 0));
    const req: ReadRequest = {
      task: 'read',
      requestId: newId(),
      noteId: this.noteId,
      title: noteTitle(editor, this.meta.title),
      noteText: docText(editor),
      targets: job.targets,
      timeZone: userTimeZone(),
      ...(imageIds.length ? { imageIds } : {}),
    };
    let res: AiResponse;
    try {
      res = await this.deps.callAi(req);
    } catch (e) {
      this.onFailure(job, classifyAiError(e));
      return;
    }
    if (!this.stillHere()) return; // the writer moved to another note: discard
    this.onSuccess();
    this.remark(job);
    this.persist();
    readAlongStore.patch({ done: readAlongStore.get().done + 1 });
    if (res.requestId && res.requestId !== req.requestId) return; // not our answer
    const kept = keepIfQuoteAlive(editor, res.thoughts ?? []);
    if (kept.length && this.deps.getPrefs().autoSpeak && this.meta.voiceEnabled) {
      for (const t of kept) {
        const first = t.messages.find((m) => m.author === 'ai');
        if (first?.text) void Promise.resolve(this.deps.speak(first.text)).catch(() => undefined);
      }
    }
  }

  private async runAnswer(job: AnswerJob): Promise<void> {
    if (!this.stillHere()) return;
    const out = await answerInvocation(this.editor, job.sentence, job.blockId);
    if (out.ok) {
      this.onSuccess();
      return;
    }
    if (out.failure) {
      this.answered.delete(job.key); // let a later pause ask again
      this.onFailure(job, out.failure);
    }
  }

  // ---------------------------------------------------------------- failures

  private onSuccess(): void {
    this.backoff = 0;
    clearAiNotice(this.notice);
    this.notice = null;
    if (readAlongStore.get().phase !== 'reading') readAlongStore.patch({ phase: 'reading' });
  }

  private onFailure(job: Job, f: AiFailure): void {
    if (this.destroyed) return;
    switch (f.kind) {
      case 'limit':
      case 'unavailable': {
        // Stop the queue; writing continues; one calm notice. Dropped blocks stay dirty for later.
        if (job.kind === 'read') {
          this.unmark(job);
          for (const t of job.targets) this.dirty.add(t.blockId);
        } else this.dirty.add(job.blockId);
        for (const j of this.queue) {
          if (j.kind === 'read') {
            this.unmark(j);
            for (const t of j.targets) this.dirty.add(t.blockId);
          } else {
            this.answered.delete(j.key);
            this.dirty.add(j.blockId);
          }
        }
        this.queue = [];
        this.pausedUntil = this.deps.now() + PAUSE_MS;
        this.notice = showAiNotice(f.message);
        this.persist();
        setEngineBusy(false);
        readAlongStore.patch({ phase: 'paused', done: 0, total: 0 });
        return;
      }
      case 'offline':
      case 'server': {
        job.attempts++;
        // The model itself failed (the server said why): say so, with the reason under "Details".
        const modelFailed = f.kind === 'server' && !!f.detail;
        if (f.kind === 'server' && job.attempts >= MAX_SERVER_ATTEMPTS) {
          if (job.kind === 'read') {
            this.unmark(job);
            readAlongStore.patch({ done: readAlongStore.get().done + 1 });
          }
          if (modelFailed) {
            this.notice = showAiNotice(NOTICE_READ_GAVE_UP, f.detail);
            if (readAlongStore.get().phase === 'retrying') readAlongStore.patch({ phase: 'idle' });
          }
          this.persist();
          return;
        }
        if (job.kind === 'read') this.unmark(job);
        else this.answered.add(job.key);
        this.queue.unshift(job);
        this.persist();
        this.backoff = this.backoff ? Math.min(BACKOFF_MAX_MS, this.backoff * 2) : BACKOFF_START_MS;
        setEngineBusy(false);
        if (modelFailed) this.notice = showAiNotice(NOTICE_READ_RETRY, f.detail);
        readAlongStore.patch({ phase: modelFailed ? 'retrying' : 'offline' });
        this.scheduleRetry(this.backoff);
        return;
      }
      case 'rejected':
        // Retrying the same request won't help. Keep the blocks marked so we don't loop on them.
        if (job.kind === 'read') readAlongStore.patch({ done: readAlongStore.get().done + 1 });
        return;
      case 'aborted':
        return;
    }
  }

  private scheduleRetry(ms: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.pump();
    }, ms);
  }

  private onOnline = (): void => {
    if (this.destroyed || !this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.pump();
  };

  // ---------------------------------------------------------------- persistence

  private loadLastRead(): void {
    const store = this.deps.storage;
    let raw: string | null = null;
    try {
      raw = store?.getItem(readStorageKey(this.noteId)) ?? null;
    } catch {
      raw = null;
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') {
          this.lastRead = parsed as Record<string, string>;
          return;
        }
      } catch {
        /* fall through */
      }
    }
    // No stored map: everything currently in the note counts as read, so opening never rereads.
    for (const b of docBlocks(this.editor)) if (b.blockId) this.lastRead[b.blockId] = hashText(b.text);
  }

  private persist(): void {
    const store = this.deps.storage;
    if (!store) return;
    try {
      // Forget blocks that no longer exist so the map doesn't grow forever.
      const live = new Set(docBlocks(this.editor).map((b) => b.blockId));
      if (live.size) for (const id of Object.keys(this.lastRead)) if (!live.has(id)) delete this.lastRead[id];
      store.setItem(readStorageKey(this.noteId), JSON.stringify(this.lastRead));
    } catch {
      /* storage full or blocked: reading still works for this session */
    }
  }

  // ---------------------------------------------------------------- test introspection
  /** @internal */
  _debug() {
    return { dirty: [...this.dirty], queue: this.queue.length, inFlight: !!this.inFlight, lastRead: { ...this.lastRead }, pausedUntil: this.pausedUntil };
  }
}
