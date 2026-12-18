// OWNER: S08 readalong-client. Frozen exports: user-initiated AI actions used by the selection
// toolbar (S06), keyboard shortcuts and threads (S09). Each updates noteSession and handles
// limit/unavailable errors by setting noteSession.aiNotice (never blocking the editor).
import type { Editor } from '@tiptap/react';
import type { AiRequest, AiResponse, AiStreamEvent, AnswerRequest } from '../../../shared/ai';
import { findQuote } from '../../../shared/anchor';
import type { Thought, ThoughtKind, ThoughtOrigin } from '../../../shared/types';
import { api } from '../lib/api';
import { newId } from '../lib/ids';
import { noteSession, removeThought, setActiveThought, upsertThoughts } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { setThoughtStatus } from '../threads/actions';
import { docBlocks, docText } from '../editor/docText';
import { callAi, streamAi } from './client';
import { classifyAiError, clearAiNotice, showAiNotice, NOTICE_DRAW_FAILED, NOTICE_UNAVAILABLE, type AiFailure } from './errors';
import { readErrorDetail } from '../../../shared/aiError';
import {
  appendPending, draftThought, imageIdsAround, noteTitle, pendingMessage, selectionQuote, updateThought, userTimeZone,
  PENDING_MESSAGE_PREFIX,
} from './context';
import { beginAiActivity, readAlongStore } from '../readalong/store';

/** Delay before a thread the model judged settled is resolved (gives the writer a beat). */
export const AUTO_RESOLVE_MS = 1500;
/** How long the "settled · Undo" offer stays. */
export const UNDO_MS = 5000;
/** Two triggers for the same selection within this window are one ask (toolbar + shortcut). */
const DEDUPE_MS = 1000;

let lastAsk: { key: string; at: number } | null = null;
let noticeSet: string | null = null;

function aiEnabled(): boolean {
  return sessionStore.get().ai?.enabled !== false;
}

function currentNoteId(): string | null {
  return noteSession.get().meta?.id ?? noteSession.get().noteId;
}

/** Shared failure handling for user actions: a calm notice, never an exception into the editor. */
export function reportAiFailure(e: unknown): AiFailure {
  const f = classifyAiError(e);
  if (f.kind === 'limit' || f.kind === 'unavailable' || f.kind === 'offline' || f.kind === 'server' || f.kind === 'rejected') {
    noticeSet = showAiNotice(f.message, f.detail);
  }
  return f;
}

function noteSucceeded(): void {
  clearAiNotice(noticeSet);
  noticeSet = null;
}

function baseFields(editor: Editor | null) {
  return {
    requestId: newId(),
    timeZone: userTimeZone(),
    title: noteTitle(editor),
    noteText: editor ? docText(editor) : '',
  };
}

/** Replace the optimistic thread with what the server returned (same id; anything else is upserted too). */
function landThoughts(draftId: string, res: AiResponse): void {
  if (!res.thoughts.some((t) => t.id === draftId)) removeThought(draftId);
  if (res.thoughts.length) upsertThoughts(res.thoughts);
}

interface ThreadCall {
  editor: Editor | null;
  thoughtId: string;
  kind: ThoughtKind;
  origin: ThoughtOrigin;
  quote: string;
  blockId: string | null;
  occurrence: number;
  request: AiRequest;
  stream: boolean;
  activate: boolean;
}

/** Show an optimistic thread, run the call (streaming text into it), then land the server's thread. */
async function runThreadCall(c: ThreadCall): Promise<AiResponse | null> {
  const noteId = c.request.noteId;
  const draft = draftThought({ id: c.thoughtId, noteId, kind: c.kind, origin: c.origin, quote: c.quote, blockId: c.blockId, occurrence: c.occurrence });
  const pendingId = draft.messages[0].id;
  upsertThoughts([draft]);
  if (c.activate) setActiveThought(c.thoughtId);
  const end = beginAiActivity();
  try {
    const res = c.stream
      ? await streamAi(c.request, (ev: AiStreamEvent) => {
          if (ev.type === 'delta') appendPending(c.thoughtId, pendingId, ev.text);
          else if (ev.type === 'sources') updateThought(c.thoughtId, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === pendingId ? { ...m, sources: ev.sources } : m)) }));
        })
      : await callAi(c.request);
    if (currentNoteId() !== noteId) return null; // the writer moved on to another note
    landThoughts(c.thoughtId, res);
    noteSucceeded();
    return res;
  } catch (e) {
    removeThought(c.thoughtId);
    reportAiFailure(e);
    return null;
  } finally {
    end();
  }
}

/** Second step of a drawing: adds an AI message with an svg to the thread. Failures stay quiet. */
async function draw(editor: Editor | null, thoughtId: string, brief?: string): Promise<void> {
  const noteId = currentNoteId();
  if (!noteId) return;
  const pending = pendingMessage(thoughtId, Date.now(), `draw-${thoughtId}`);
  updateThought(thoughtId, (t) => ({ ...t, messages: [...t.messages, pending] }));
  const end = beginAiActivity();
  try {
    const res = await callAi({ task: 'draw', noteId, thoughtId, brief, ...baseFields(editor) });
    if (currentNoteId() !== noteId) return;
    if (res.thoughts.length) upsertThoughts(res.thoughts);
    else updateThought(thoughtId, (t) => ({ ...t, messages: t.messages.filter((m) => m.id !== pending.id) }));
    // The thread says "I couldn't draw that one."; the notice says why, under "Details".
    const why = readErrorDetail(res.errorDetail);
    if (why) noticeSet = showAiNotice(NOTICE_DRAW_FAILED, why);
    else noteSucceeded();
  } catch (e) {
    updateThought(thoughtId, (t) => ({ ...t, messages: t.messages.filter((m) => m.id !== pending.id) }));
    reportAiFailure(e);
  } finally {
    end();
  }
}

function guardAi(): boolean {
  if (aiEnabled()) return true;
  noticeSet = showAiNotice(sessionStore.get().ai?.message || NOTICE_UNAVAILABLE);
  return false;
}

/** "Look at this" (no message) or "Ask…" (with message) about the current selection. */
export async function askAboutSelection(editor: Editor, message?: string): Promise<void> {
  const noteId = currentNoteId();
  const sel = selectionQuote(editor, false);
  if (!noteId || !sel) return;
  const key = `${sel.blockId}|${sel.occurrence}|${sel.quote}|${message ?? ''}`;
  const now = Date.now();
  if (lastAsk && lastAsk.key === key && now - lastAsk.at < DEDUPE_MS) return;
  lastAsk = { key, at: now };
  if (!guardAi()) return;
  const thoughtId = newId();
  const msg = message?.trim() || undefined;
  await runThreadCall({
    editor, thoughtId, kind: 'question', origin: 'ask', quote: sel.quote, blockId: sel.blockId, occurrence: sel.occurrence,
    activate: true, stream: true,
    request: {
      task: 'ask', noteId, thoughtId, quote: sel.quote, blockId: sel.blockId, message: msg,
      imageIds: nonEmpty(imageIdsAround(editor, [sel.blockPos])), ...baseFields(editor),
    },
  });
}

/** "Sketch it": visualize the selection, then call draw. */
export async function visualizeSelection(editor: Editor, message?: string): Promise<void> {
  const noteId = currentNoteId();
  const sel = selectionQuote(editor, false);
  if (!noteId || !sel) return;
  if (!guardAi()) return;
  const thoughtId = newId();
  const res = await runThreadCall({
    editor, thoughtId, kind: 'sketch', origin: 'visualize', quote: sel.quote, blockId: sel.blockId, occurrence: sel.occurrence,
    activate: true, stream: false,
    request: {
      task: 'visualize', noteId, thoughtId, quote: sel.quote, blockId: sel.blockId, message: message?.trim() || undefined,
      imageIds: nonEmpty(imageIdsAround(editor, [sel.blockPos])), ...baseFields(editor),
    },
  });
  if (res && res.drawing !== false) {
    const brief = (res as { drawBrief?: string }).drawBrief;
    await draw(editor, res.thoughts[0]?.id ?? thoughtId, brief?.trim() || message?.trim() || sel.quote);
  }
}

// ---- reply ----

const resolveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let undoTimer: ReturnType<typeof setTimeout> | null = null;

function cancelAutoResolve(thoughtId: string): void {
  const t = resolveTimers.get(thoughtId);
  if (t) clearTimeout(t);
  resolveTimers.delete(thoughtId);
}

function scheduleAutoResolve(thoughtId: string): void {
  cancelAutoResolve(thoughtId);
  resolveTimers.set(
    thoughtId,
    setTimeout(() => {
      resolveTimers.delete(thoughtId);
      const t = noteSession.get().thoughts.find((x) => x.id === thoughtId);
      if (!t || t.status !== 'open' || t.pinned) return; // pinned threads stay in view
      void setThoughtStatus(thoughtId, 'resolved');
      if (undoTimer) clearTimeout(undoTimer);
      readAlongStore.patch({ undo: { thoughtId, until: Date.now() + UNDO_MS } });
      undoTimer = setTimeout(() => {
        undoTimer = null;
        if (readAlongStore.get().undo?.thoughtId === thoughtId) readAlongStore.patch({ undo: null });
      }, UNDO_MS);
    }, AUTO_RESOLVE_MS),
  );
}

/** Undo an auto-resolve (from the "settled · Undo" toast). */
export async function undoAutoResolve(): Promise<void> {
  const u = readAlongStore.get().undo;
  if (!u) return;
  readAlongStore.patch({ undo: null });
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = null;
  await setThoughtStatus(u.thoughtId, 'open');
}

/**
 * Reply in a thread (streams), follows up with draw when the model asks for it.
 * The writer's message shows at once; the AI's answer streams in under it. On failure the thread
 * goes back to how it was, the calm notice shows, and the promise rejects so the reply box can keep
 * the writer's text (nothing they typed is lost).
 */
export async function replyInThread(thoughtId: string, message: string): Promise<void> {
  const text = message.trim();
  const before = noteSession.get().thoughts.find((t) => t.id === thoughtId);
  const noteId = currentNoteId();
  if (!before || !noteId || !text) return;
  cancelAutoResolve(thoughtId);
  if (!aiEnabled()) {
    noticeSet = showAiNotice(sessionStore.get().ai?.message || NOTICE_UNAVAILABLE);
    throw new Error(noticeSet);
  }
  const editor = noteSession.get().editor;
  const messageId = newId();
  const now = Date.now();
  const pending = pendingMessage(thoughtId, now, messageId);
  upsertThoughts([
    {
      ...before,
      updatedAt: now,
      messages: [...before.messages, { id: messageId, thoughtId, author: 'user', text, svg: null, sources: [], createdAt: now }, pending],
    },
  ]);
  const end = beginAiActivity();
  let res: AiResponse;
  try {
    res = await streamAi({ task: 'reply', noteId, thoughtId, messageId, message: text, ...baseFields(editor) }, (ev) => {
      if (ev.type === 'delta') appendPending(thoughtId, pending.id, ev.text);
      else if (ev.type === 'sources') updateThought(thoughtId, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === pending.id ? { ...m, sources: ev.sources } : m)) }));
    });
  } catch (e) {
    updateThought(thoughtId, (t) => ({ ...t, messages: t.messages.filter((m) => m.id !== messageId && m.id !== pending.id) }));
    reportAiFailure(e);
    throw e;
  } finally {
    end();
  }
  if (currentNoteId() !== noteId) return;
  if (res.thoughts.length) upsertThoughts(res.thoughts);
  else updateThought(thoughtId, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === pending.id ? { ...m, id: `ai-${messageId}` } : m)) }));
  noteSucceeded();
  if (res.drawing) await draw(editor, thoughtId, text);
  if (res.resolved) scheduleAutoResolve(thoughtId);
}

// ---- answer (used by the read-along loop for "<AI_CALL_NAME>, …" in the text) ----

export interface AnswerOutcome {
  ok: boolean;
  failure?: AiFailure;
}

/**
 * Answer an invocation sentence written in the note. Streams into an optimistic thread on that
 * sentence. If the sentence was deleted while the answer was on its way, the thread is removed
 * and deleted on the server.
 */
export async function answerInvocation(editor: Editor, sentence: string, blockId: string | null): Promise<AnswerOutcome> {
  const noteId = currentNoteId();
  if (!noteId) return { ok: false };
  const thoughtId = newId();
  const draft = draftThought({ id: thoughtId, noteId, kind: 'answer', origin: 'answer', quote: sentence, blockId });
  const pendingId = draft.messages[0].id;
  upsertThoughts([draft]);
  const req: AnswerRequest = { task: 'answer', noteId, thoughtId, invocation: sentence, blockId, ...baseFields(editor) };
  try {
    const res = await streamAi(req, (ev) => {
      if (ev.type === 'delta') appendPending(thoughtId, pendingId, ev.text);
    });
    if (currentNoteId() !== noteId) return { ok: true };
    if (!res.thoughts.some((t) => t.id === thoughtId)) removeThought(thoughtId);
    keepIfQuoteAlive(editor, res.thoughts);
    noteSucceeded();
    return { ok: true };
  } catch (e) {
    removeThought(thoughtId);
    return { ok: false, failure: classifyAiError(e) };
  }
}

/**
 * Land returned threads, dropping (and deleting on the server) any whose quote is no longer in
 * the note: the writer deleted that sentence while the request was in flight.
 */
export function keepIfQuoteAlive(editor: Editor, thoughts: Thought[]): Thought[] {
  if (!thoughts.length) return [];
  const blocks = editor.isDestroyed ? [] : docBlocks(editor);
  const texts = blocks.map((b) => b.text);
  const kept: Thought[] = [];
  for (const t of thoughts) {
    const hint = t.blockId ? blocks.findIndex((b) => b.blockId === t.blockId) : -1;
    const found = findQuote(texts, t.quote, hint >= 0 ? { blockIndex: hint, occurrence: t.occurrence } : undefined);
    if (!found) {
      removeThought(t.id);
      void api.deleteThought(t.id).catch(() => undefined);
      continue;
    }
    kept.push(t);
  }
  if (kept.length) upsertThoughts(kept);
  return kept;
}

function nonEmpty<T>(a: T[]): T[] | undefined {
  return a.length ? a : undefined;
}

/** True while a message id belongs to text still being written. */
export const isPendingId = (id: string): boolean => id.startsWith(PENDING_MESSAGE_PREFIX);

/** Test hook. */
export function _resetActionsForTests(): void {
  lastAsk = null;
  noticeSet = null;
  for (const t of resolveTimers.values()) clearTimeout(t);
  resolveTimers.clear();
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = null;
}
