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
