// OWNER: S11 side-chat. State of the side chat for the open note, kept outside React so an
// answer keeps streaming while the drawer is closed. All server calls live here.
import { ROUTES } from '../../../shared/api';
import { STORAGE_PREFIX } from '../../../shared/brand';
import type { AiStreamEvent, ChatRequest } from '../../../shared/ai';
import type { ChatMessage, Memory, Source, Thought, ToolResult } from '../../../shared/types';
import { CONNECTOR_ROUTES, type ApprovalDecision, type ToolApproval } from '../../../shared/connectors';
import { api, ApiError, request } from '../lib/api';
import { postSse } from '../lib/sse';
import { createStore } from '../lib/store';
import { readErrorDetail, type AiErrorDetail } from '../../../shared/aiError';
import { newId } from '../lib/ids';
import { noteSession, upsertThoughts } from '../state/noteSession';
import { chatNoteContext, pinTarget, type ChatNoteContext } from './noteContext';

/** S11 addition (not in shared/api.ts yet): pin a chat answer into the margin. */
export const chatPinPath = (noteId: string, messageId: string): string => `${ROUTES.noteChat(noteId)}/${messageId}/pin`;

export interface StreamingTurn {
  /** Server id of the AI message (from `start`). */
  messageId: string | null;
  text: string;
  tools: ToolResult[];
  sources: Source[];
  /** Connector calls waiting for the writer's yes or no (Slice E). */
  approvals: ToolApproval[];
}

export interface ChatState {
  noteId: string | null;
  messages: ChatMessage[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  streaming: StreamingTurn | null;
  /** Calm one-line notice (limit, AI down, network). */
  notice: string | null;
  /** What went wrong behind `notice` (shown under "Details"); only while that notice is shown. */
  noticeDetail: { notice: string; detail: AiErrorDetail } | null;
  /** The memory saved by the last answer, for the "Saved to About you · Undo" chip. */
  memory: { item: Memory; undone: boolean } | null;
  /** Per-message feedback (copied, pinned), keyed by message id. */
  flash: Record<string, string>;
  /** A message the server refused (limit, AI down): handed back to the input so nothing is lost. */
  draftBack: string | null;
  /** Id of a saved AI message that is streaming again after an approval decision. */
  resumingId: string | null;
  /** callId of the approval being sent. */
  deciding: string | null;
}

const initial: ChatState = {
  noteId: null, messages: [], status: 'idle', streaming: null, notice: null, noticeDetail: null, memory: null, flash: {}, draftBack: null,
  resumingId: null, deciding: null,
};

export const chatStore = createStore<ChatState>({ ...initial });

let controller: AbortController | null = null;
let loadSeq = 0;

/** Load (or reload) the history of a note. Switching notes stops any answer in flight. */
export async function loadChat(noteId: string): Promise<void> {
  const s = chatStore.get();
  if (s.noteId !== noteId) {
    stopChat();
    chatStore.set({ ...initial, noteId, status: 'loading' });
  } else if (s.streaming || s.resumingId) {
    return; // keep the live answer
  }
  const seq = ++loadSeq;
  try {
    const { messages } = await api.chatHistory(noteId);
    if (seq !== loadSeq || chatStore.get().noteId !== noteId) return;
    chatStore.patch({ messages, status: 'ready' });
  } catch (e) {
    if (seq !== loadSeq || chatStore.get().noteId !== noteId) return;
    chatStore.patch({ status: 'error', notice: noticeFor(e, 'The chat could not load. Your note is fine.') });
  }
}

/** The server's error detail carried by a refused request, if any. */
function detailOf(e: unknown): AiErrorDetail | null {
  if (!(e instanceof ApiError) || !e.body || typeof e.body !== 'object') return null;
  return readErrorDetail((e.body as { errorDetail?: unknown }).errorDetail);
}

/** The detail behind the notice on screen, or null when the notice is about something else. */
export function currentNoticeDetail(s: Pick<ChatState, 'notice' | 'noticeDetail'>): AiErrorDetail | null {
  return s.notice && s.noticeDetail?.notice === s.notice ? s.noticeDetail.detail : null;
}

export function noticeFor(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 429 || e.status === 503) return e.message || fallback;
    if (e.status === 404) return 'This note is no longer here.';
    if (e.status === 0 || e.status >= 500) return fallback;
    return e.message || fallback;
  }
  if (e instanceof TypeError) return 'You seem to be offline. Your note still saves on this device.';
  return fallback;
}

export interface SendOptions {
  web?: boolean;
  workspace?: boolean;
  /** Overrides the note context (tests, or callers that already have it). */
  context?: ChatNoteContext;
}

/** Send one message and stream the answer. Resolves when the answer is done (or failed). */
export async function sendChat(text: string, opts: SendOptions = {}): Promise<ChatMessage | null> {
  const noteId = chatStore.get().noteId;
  const clean = text.trim();
  if (!noteId || !clean || chatStore.get().streaming || chatStore.get().resumingId) return null;
  const ctx = opts.context ?? chatNoteContext();
  const body: ChatRequest = { id: newId(), text: clean, ...ctx, web: opts.web, workspace: opts.workspace };
  const mine: ChatMessage = {
    id: body.id, noteId, author: 'user', text: clean, svg: null, sources: [], toolResults: [], createdAt: Date.now(),
  };
  const ac = new AbortController();
  controller = ac;
  chatStore.set((s) => ({
    ...s,
    // A new message expires any call still waiting for an answer (the server does the same).
    messages: [...expirePending(s.messages), mine],
    streaming: { messageId: null, text: '', tools: [], sources: [], approvals: [] },
    notice: null,
    draftBack: null,
    memory: s.memory && !s.memory.undone ? s.memory : null,
  }));
  const still = () => chatStore.get().noteId === noteId && controller === ac;
  const patchTurn = (fn: (t: StreamingTurn) => StreamingTurn) => {
    if (!still()) return;
    chatStore.set((s) => (s.streaming ? { ...s, streaming: fn(s.streaming) } : s));
  };
  let done: ChatMessage | null = null;
  let failed: string | null = null;
  let failedDetail: AiErrorDetail | null = null;
  try {
    for await (const ev of postSse(ROUTES.noteChat(noteId), body, ac.signal)) {
      if (!still()) break;
      apply(ev);
    }
  } catch (e) {
    if (!ac.signal.aborted) {
      failed = noticeFor(e, 'The answer did not come through. Try again in a moment.');
      failedDetail = detailOf(e);
    }
    // The server never saved this message if it refused before streaming.
    if (e instanceof ApiError && still()) {
      chatStore.set((s) => ({ ...s, messages: s.messages.filter((m) => m.id !== mine.id), draftBack: clean }));
    }
  }

  function apply(ev: AiStreamEvent): void {
    switch (ev.type) {
      case 'start':
        patchTurn((t) => ({ ...t, messageId: ev.messageId }));
        break;
      case 'tool':
        patchTurn((t) => ({ ...t, tools: [...t.tools, ev.result] }));
        break;
      case 'sources':
        patchTurn((t) => ({ ...t, sources: ev.sources }));
        break;
      case 'approval':
        patchTurn((t) => ({ ...t, approvals: upsertApproval(t.approvals, ev.approval) }));
        break;
      case 'delta':
        patchTurn((t) => ({ ...t, text: t.text + ev.text }));
        break;
      case 'memory':
        if (still()) chatStore.patch({ memory: { item: ev.memory, undone: false } });
        break;
      case 'done':
        if (ev.message) done = ev.message;
        break;
      case 'error':
        failed = ev.error.message || 'The answer stopped partway. Try again.';
        failedDetail = readErrorDetail(ev.error.errorDetail);
        break;
    }
  }

  if (controller === ac) controller = null;
  if (chatStore.get().noteId !== noteId) return done;
  const finished = done as ChatMessage | null;
  chatStore.set((s) => ({
    ...s,
    messages: finished ? [...s.messages, finished] : s.messages,
    streaming: null,
    notice: failed ?? (ac.signal.aborted && !finished ? 'Stopped.' : s.notice),
    noticeDetail: failed && failedDetail ? { notice: failed, detail: failedDetail } : failed ? null : s.noticeDetail,
  }));
  return finished;
}

/** Stop the answer in flight (nothing is saved for it). */
export function stopChat(): void {
  controller?.abort();
  controller = null;
  const s = chatStore.get();
  if (s.streaming || s.resumingId) chatStore.patch({ streaming: null, resumingId: null, deciding: null, notice: 'Stopped.' });
}

// ---------- connector approvals (Slice E) ----------

function upsertApproval(list: ToolApproval[] | undefined, a: ToolApproval): ToolApproval[] {
  const cur = list ?? [];
  return cur.some((x) => x.callId === a.callId) ? cur.map((x) => (x.callId === a.callId ? a : x)) : [...cur, a];
}

function expirePending(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) =>
    m.approvals?.some((a) => a.status === 'pending')
      ? { ...m, approvals: m.approvals.map((a) => (a.status === 'pending' ? { ...a, status: 'expired' as const } : a)) }
      : m,
  );
}

function approvalNotice(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'args_changed':
        return 'That request changed before it ran, so nothing happened. Ask again if you still want it.';
      case 'already_decided':
        return 'That request was already answered.';
      case 'approval_expired':
        return 'That request expired, so nothing ran. Ask again if you still want it.';
    }
    if (e.status === 404) return 'That request is no longer here.';
  }
  return noticeFor(e, 'The answer did not come through. Try again in a moment.');
}

/**
 * Allow or refuse one connector call. The server resumes the same AI message: its text stays,
 * new words append, and `done` replaces it. The exact `argsHash` the card showed is sent back,
 * so nothing runs if the arguments changed in between.
 */
export async function decideApproval(
  noteId: string,
  approval: ToolApproval,
  decision: ApprovalDecision['decision'],
): Promise<ChatMessage | null> {
  const s0 = chatStore.get();
  if (s0.noteId !== noteId || s0.streaming || s0.resumingId) return null;
  const target = s0.messages.find((m) => m.approvals?.some((a) => a.callId === approval.callId));
  if (!target) return null;
  let targetId = target.id;
  const ac = new AbortController();
  controller = ac;
  chatStore.set((s) => ({ ...s, resumingId: targetId, deciding: approval.callId, notice: null }));
  const still = () => chatStore.get().noteId === noteId && controller === ac;
  const patchMsg = (fn: (m: ChatMessage) => ChatMessage) => {
    if (!still()) return;
    chatStore.set((s) => ({ ...s, messages: s.messages.map((m) => (m.id === targetId ? fn(m) : m)) }));
  };
  const body: ApprovalDecision = { decision, argsHash: approval.argsHash };
  let done: ChatMessage | null = null;
  let failed: string | null = null;
  let failedDetail: AiErrorDetail | null = null;
  let refused = false;
  try {
    for await (const ev of postSse(CONNECTOR_ROUTES.approve(noteId, approval.callId), body, ac.signal)) {
      if (!still()) break;
      switch (ev.type) {
        case 'start': {
          const nextId = ev.messageId;
          if (nextId && nextId !== targetId) {
            const prev = targetId;
            targetId = nextId;
            chatStore.set((s) => ({ ...s, resumingId: nextId, messages: s.messages.map((m) => (m.id === prev ? { ...m, id: nextId } : m)) }));
          }
          const status = decision === 'approve' ? 'approved' : 'denied';
          patchMsg((m) => ({ ...m, approvals: upsertApproval(m.approvals, { ...approval, status }) }));
          chatStore.patch({ deciding: null });
          break;
        }
        case 'delta':
          patchMsg((m) => ({ ...m, text: m.text + ev.text }));
          break;
        case 'tool':
          patchMsg((m) => ({ ...m, toolResults: [...m.toolResults, ev.result] }));
          break;
        case 'sources':
          patchMsg((m) => ({ ...m, sources: ev.sources }));
          break;
        case 'approval':
          patchMsg((m) => ({ ...m, approvals: upsertApproval(m.approvals, ev.approval) }));
          break;
        case 'memory':
          chatStore.patch({ memory: { item: ev.memory, undone: false } });
          break;
        case 'done':
          if (ev.message) done = ev.message;
          break;
        case 'error':
          failed = ev.error.message || 'The answer stopped partway. Try again.';
          failedDetail = readErrorDetail(ev.error.errorDetail);
          break;
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) {
      failed = approvalNotice(e);
      failedDetail = detailOf(e);
      refused = e instanceof ApiError;
    }
  }

  if (controller === ac) controller = null;
  if (chatStore.get().noteId !== noteId) return done;
  const finished = done as ChatMessage | null;
  chatStore.set((s) => ({
    ...s,
    messages: finished ? s.messages.map((m) => (m.id === targetId ? finished : m)) : s.messages,
    resumingId: null,
    deciding: null,
    notice: failed ?? s.notice,
    noticeDetail: failed && failedDetail ? { notice: failed, detail: failedDetail } : failed ? null : s.noticeDetail,
  }));
  // The server said no before running anything: show what it has now.
  if (refused) await loadChat(noteId);
  return finished;
}

export async function clearChat(): Promise<void> {
  const noteId = chatStore.get().noteId;
  if (!noteId) return;
  stopChat();
  const before = chatStore.get().messages;
  chatStore.patch({ messages: [], memory: null, notice: null });
  try {
    await api.clearChat(noteId);
  } catch (e) {
    if (chatStore.get().noteId === noteId) chatStore.patch({ messages: before, notice: noticeFor(e, 'The chat could not be cleared.') });
  }
}

/** Undo the memory the last answer saved ("Saved to About you · Undo"). */
export async function undoMemory(): Promise<void> {
  const m = chatStore.get().memory;
  if (!m || m.undone) return;
  chatStore.patch({ memory: { ...m, undone: true } });
  try {
    await api.deleteMemory(m.item.id);
  } catch (e) {
    chatStore.patch({ memory: { ...m, undone: false }, notice: noticeFor(e, 'That memory could not be removed. You can delete it in Settings.') });
  }
}

export function dismissMemory(): void {
  chatStore.patch({ memory: null });
}

let flashTimers: Record<string, ReturnType<typeof setTimeout>> = {};
export function flash(messageId: string, text: string, ms = 1800): void {
  chatStore.set((s) => ({ ...s, flash: { ...s.flash, [messageId]: text } }));
  clearTimeout(flashTimers[messageId]);
  flashTimers[messageId] = setTimeout(() => {
    chatStore.set((s) => {
      const { [messageId]: _gone, ...rest } = s.flash;
      return { ...s, flash: rest };
    });
  }, ms);
}

/**
 * Pin an answer into the margin: a pinned thread on the selection, or on the sentence at the
 * caret. Returns the new thread, or null (with a flash explaining why).
 */
export async function pinToMargin(messageId: string): Promise<Thought | null> {
  const noteId = chatStore.get().noteId;
  if (!noteId) return null;
  const target = pinTarget();
  if (!target) {
    flash(messageId, 'Put your cursor on a sentence first');
    return null;
  }
  try {
    const { thought } = await request<{ thought: Thought }>('POST', chatPinPath(noteId, messageId), {
      quote: target.quote, blockId: target.blockId, occurrence: target.occurrence,
    });
    if (noteSession.get().noteId === noteId) upsertThoughts([thought]);
    flash(messageId, 'Pinned in the margin');
    return thought;
  } catch (e) {
    flash(messageId, noticeFor(e, 'Could not pin that'));
    return null;
  }
}

export function resetChat(): void {
  stopChat();
  for (const t of Object.values(flashTimers)) clearTimeout(t);
  flashTimers = {};
  chatStore.set({ ...initial });
}

// ---------- the drawer stays open across notes when pinned (per device) ----------

const PINNED_KEY = `${STORAGE_PREFIX}:chat:pinned`;

export function isDrawerPinned(): boolean {
  try {
    return localStorage.getItem(PINNED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDrawerPinned(on: boolean): void {
  try {
    if (on) localStorage.setItem(PINNED_KEY, '1');
    else localStorage.removeItem(PINNED_KEY);
  } catch {
    /* private mode: the pin just won't stick */
  }
}

export function toggleChat(open?: boolean): void {
  const next = open ?? !noteSession.get().chatOpen;
  noteSession.patch({ chatOpen: next });
}
