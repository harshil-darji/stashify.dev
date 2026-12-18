// OWNER: S09 threads-ui. Frozen exports: thread status changes (optimistic, rolled back on error).
// Extra (non-frozen) helpers used by the card: undo toasts, copy, turn into a note.
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { noteSession, setActiveThought, upsertThoughts } from '../state/noteSession';
import { PAGES } from '../../../shared/api';
import type { Thought, ThoughtStatus } from '../../../shared/types';
import { aiPlainText } from './markdown';
import { showToast } from './toast';

function findThought(id: string): Thought | undefined {
  return noteSession.get().thoughts.find((t) => t.id === id);
}

/** Merge server fields we changed into the current local copy (keeps streamed messages). */
function applyServer(id: string, server: Thought | undefined): void {
  const cur = findThought(id);
  if (!cur || !server) return;
  upsertThoughts([{ ...cur, status: server.status, pinned: server.pinned, updatedAt: server.updatedAt }]);
}

function failed(): void {
  showToast({ message: "That didn't save. Try again in a moment." });
}

export async function setThoughtStatus(id: string, status: ThoughtStatus): Promise<void> {
  const prev = findThought(id);
  if (prev) {
    upsertThoughts([{ ...prev, status }]);
    if (status !== 'open' && noteSession.get().activeThoughtId === id && !prev.pinned) setActiveThought(null);
  }
  try {
    const res = await api.patchThought(id, { status });
    applyServer(id, res?.thought);
  } catch {
    const cur = findThought(id);
    // Roll back only if nothing newer changed it in the meantime.
    if (prev && cur && cur.status === status) upsertThoughts([{ ...cur, status: prev.status }]);
    failed();
  }
}

export async function togglePin(id: string): Promise<void> {
  const prev = findThought(id);
  if (!prev) return;
  const pinned = !prev.pinned;
  upsertThoughts([{ ...prev, pinned }]);
  try {
    const res = await api.patchThought(id, { pinned });
    applyServer(id, res?.thought);
  } catch {
    const cur = findThought(id);
    if (cur && cur.pinned === pinned) upsertThoughts([{ ...cur, pinned: prev.pinned }]);
    failed();
  }
}

const UNDO_MS = 5000;

/** Dismiss with a 5s "Undo" toast. */
export async function dismissWithUndo(id: string): Promise<void> {
  const before = findThought(id)?.status ?? 'open';
  await setThoughtStatus(id, 'dismissed');
  showToast({ message: 'Note dismissed.', actionLabel: 'Undo', onAction: () => void setThoughtStatus(id, before), ms: UNDO_MS });
}

/** Resolve with a 5s "Undo" toast. S08 can reuse this for the auto-resolve after "thanks". */
export async function resolveWithUndo(id: string): Promise<void> {
  const before = findThought(id)?.status ?? 'open';
  await setThoughtStatus(id, 'resolved');
  showToast({ message: 'Marked as settled.', actionLabel: 'Undo', onAction: () => void setThoughtStatus(id, before), ms: UNDO_MS });
}

/** What Resolve all and Dismiss all clear: this note's open threads that aren't pinned. */
export function clearableThoughts(thoughts: Thought[], noteId: string | null): Thought[] {
  return thoughts.filter((t) => t.status === 'open' && !t.pinned && (noteId === null || t.noteId === noteId));
}

export interface ClearOptions {
  /** Replaces the toast's message, e.g. when the note also went quiet. */
  message?: string;
  /** Runs on Undo after the threads are back. */
  onUndo?: () => void;
}

/** Put threads that a bulk action changed back to open, unless something newer moved them. */
function reopenLocally(ids: string[], from: ThoughtStatus): void {
  const back = ids.map(findThought).filter((t): t is Thought => !!t && t.status === from);
  if (back.length) upsertThoughts(back.map((t) => ({ ...t, status: 'open' as const })));
}

/**
 * Resolve all or Dismiss all, with one Undo toast. Pinned threads stay. Returns how many
 * threads it cleared (0 when there was nothing to clear or the save failed).
 */
export async function clearMargin(noteId: string, status: 'resolved' | 'dismissed', opts: ClearOptions = {}): Promise<number> {
  const targets = clearableThoughts(noteSession.get().thoughts, noteId);
  if (targets.length === 0) return 0;
  const ids = targets.map((t) => t.id);
  const active = noteSession.get().activeThoughtId;
  upsertThoughts(targets.map((t) => ({ ...t, status })));
  if (active && ids.includes(active)) setActiveThought(null);

  try {
    const res = await api.setThoughtsStatus(noteId, { ids, status });
    for (const t of res?.thoughts ?? []) applyServer(t.id, t);
  } catch {
    reopenLocally(ids, status);
    failed();
    return 0;
  }

  const undo = async () => {
    reopenLocally(ids, status);
    try {
      const res = await api.setThoughtsStatus(noteId, { ids, status: 'open' });
      for (const t of res?.thoughts ?? []) applyServer(t.id, t);
    } catch {
      failed();
    }
    opts.onUndo?.();
  };
  const what = ids.length === 1 ? '1 note' : `${ids.length} notes`;
  const message = opts.message ?? (status === 'resolved' ? `Settled ${what}.` : `Dismissed ${what}.`);
  showToast({ message, actionLabel: 'Undo', onAction: () => void undo(), ms: UNDO_MS });
  return ids.length;
}

/** The whole thread as plain text: the quote, then each message. */
export function thoughtPlainText(t: Thought): string {
  const lines = [`“${t.quote}”`, ''];
  for (const m of t.messages) {
    const body = m.author === 'ai' ? aiPlainText(m.text) : m.text.trim();
    if (!body && m.svg) lines.push(m.author === 'ai' ? '(a sketch)' : '');
    else if (body) lines.push(m.author === 'ai' ? body : `Me: ${body}`);
    lines.push('');
  }
  const sources = t.messages.flatMap((m) => m.sources ?? []);
  if (sources.length) {
    lines.push('Sources:');
    for (const s of sources) lines.push(`[${s.n}] ${s.title} ${s.url}`);
  }
  return lines.join('\n').trim();
}

/** What "Read aloud" speaks: the AI's words only, without citation markers. */
export function thoughtSpeechText(t: Thought): string {
  return t.messages
    .filter((m) => m.author === 'ai' && m.text.trim())
    .map((m) => aiPlainText(m.text, { citations: false }))
    .join('\n\n');
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy') ?? false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function copyThought(t: Thought): Promise<void> {
  const ok = await copyText(thoughtPlainText(t));
  showToast({ message: ok ? 'Copied.' : "Couldn't reach the clipboard.", ms: 2500 });
}

/** "Turn into a note": the server makes a new note from the thread; we open it. */
export async function turnIntoNote(id: string): Promise<void> {
  try {
    const res = await api.thoughtToNote(id);
    navigate(PAGES.note(res.note.id));
  } catch {
    showToast({ message: "Couldn't make a note from this one. Try again in a moment." });
  }
}
