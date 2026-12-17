// OWNER: S03 notes-sync. Quiet visible save indicator ("Saved", "Saving…", "Saved on this device"
// while offline, "Couldn't reach the server · Saved on this device" with a retry). The
// beforeunload guard lives in openNoteDoc, so it holds even where this indicator isn't mounted.
import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { getSyncControls, syncStore, type SyncInfo } from './syncState';
import './saveStatus.css';

const timeFmt = (t: number) => {
  try {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
};

export interface SaveStatusView {
  tone: 'quiet' | 'busy' | 'ok' | 'local' | 'problem';
  label: string;
  detail: string;
  action: 'retry' | 'restore' | null;
}

/** Pure mapping from sync state to what the indicator says (exported for tests). */
export function describeSaveStatus(s: SyncInfo): SaveStatusView {
  if (s.deleted) {
    return {
      tone: 'problem',
      label: 'This note was deleted in another window',
      detail: s.localOk ? 'Your words are kept on this device. Restore it to keep writing here.' : 'Restore it to keep your words.',
      action: 'restore',
    };
  }
  switch (s.status) {
    case 'saving':
      return { tone: 'busy', label: 'Saving…', detail: 'Sending your latest changes.', action: null };
    case 'saved':
      return {
        tone: 'ok',
        label: 'Saved',
        detail: s.lastSavedAt ? `Saved at ${timeFmt(s.lastSavedAt)}.` : 'Everything is saved.',
        action: null,
      };
    case 'offline':
      return s.localOk
        ? { tone: 'local', label: 'Saved on this device', detail: 'You are offline. Changes will sync when you are back online.', action: 'retry' }
        : { tone: 'problem', label: 'Offline · not saved yet', detail: 'This browser can\'t keep a local copy. Keep this tab open until you are back online.', action: 'retry' };
    case 'error': {
      const where = s.localOk ? 'Saved on this device' : 'Not saved yet';
      if (s.problem === 'too_large') {
        return { tone: 'problem', label: `Too large to sync · ${where}`, detail: 'This note is over the server\'s size limit. Try splitting it into two notes.', action: 'retry' };
      }
      if (s.problem === 'signed_out') {
        return { tone: 'problem', label: `Signed out · ${where}`, detail: 'Sign in again in another tab, then retry.', action: 'retry' };
      }
      return { tone: 'problem', label: `Couldn't reach the server · ${where}`, detail: 'Retrying on its own.', action: 'retry' };
    }
    default:
      return { tone: 'quiet', label: '', detail: '', action: null };
  }
}

export function SaveStatus() {
  const info = useStore(syncStore, (s) => s);
  const view = describeSaveStatus(info);
  // Show "Saving…" only when a save takes a moment, so typing doesn't make the header flicker.
  const [showBusy, setShowBusy] = useState(false);
  useEffect(() => {
    if (view.tone !== 'busy') { setShowBusy(false); return; }
    const t = setTimeout(() => setShowBusy(true), 600);
    return () => clearTimeout(t);
  }, [view.tone]);

  const shown = view.tone === 'busy' && !showBusy ? describeSaveStatus({ ...info, status: info.lastSavedAt ? 'saved' : 'idle' }) : view;
  const [working, setWorking] = useState(false);

  const act = async () => {
    const c = getSyncControls();
    if (!c || c.noteId !== info.noteId) return;
    if (view.action === 'retry') c.retry();
    if (view.action === 'restore') {
      setWorking(true);
      try { await c.restore(); } finally { setWorking(false); }
    }
  };

  return (
    <div
      className={`sync-status sync-status--${shown.tone}`}
      data-testid="save-status"
      data-state={info.deleted ? 'deleted' : info.status}
      role="status"
      aria-live="polite"
      title={shown.detail || undefined}
    >
      {shown.label ? (
        <>
          <span className="sync-status__dot" aria-hidden="true" />
          <span className="sync-status__label">{shown.label}</span>
          {shown.detail && (shown.tone === 'local' || shown.tone === 'problem') ? <span className="sync-status__sr">{` ${shown.detail}`}</span> : null}
          {view.action ? (
            <button type="button" className="sync-status__action" onClick={act} disabled={working}>
              {view.action === 'restore' ? (working ? 'Restoring…' : 'Restore') : 'Retry now'}
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
