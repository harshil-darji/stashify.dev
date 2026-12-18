// OWNER: S10 note-header. Row above the title: persona picker · goal ("Steer") · mode picker
// · margin menu (Resolve all, Dismiss all, Clear and go quiet; only while notes are open)
// (reads along / stays quiet) · Co-writer toggle (it may write when asked) · Voice toggle · Web toggle · Share (opens ShareDialog, S16)
// · overflow (copy, export, only my words, duplicate, move to folder, delete).
// Faded until hover/focus. Every choice is saved on the note (PATCH /api/notes/:id), except
// "only my words", a view kept per note in this browser (see wordsOnly.ts).
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { ShareDialog } from '../share/ShareDialog';
import type { NoteMeta } from '../../../shared/types';
import { HDR } from './copy';
import { GoalEditor } from './GoalEditor';
import { MarginMenu } from './MarginMenu';
import { ModePicker } from './ModePicker';
import { OverflowMenu } from './OverflowMenu';
import { PersonaPicker } from './PersonaPicker';
import { HeaderToggle } from './Toggle';
import { Globe, Pen, ShareIcon, Voice } from './icons';
import { clearMetaError, updateNoteMeta, useMetaError, useNoteMeta } from './noteMeta';
import { setWordsOnly, useWordsOnly } from './wordsOnly';
import './header.css';

export function NoteHeader(props: { note: NoteMeta }) {
  const meta = useNoteMeta(props.note);
  const id = meta.id;
  const ai = useStore(sessionStore, (s) => s.ai);
  const editor = useStore(noteSession, (s) => (s.noteId === null || s.noteId === id ? s.editor : null));
  const wordsOnly = useWordsOnly(id);
  const error = useMetaError();
  const [shareOpen, setShareOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const shareBtn = useRef<HTMLButtonElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const announce = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2400);
  };
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  // A failed save shows one calm line, then fades.
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(clearMetaError, 5000);
    return () => clearTimeout(t);
  }, [error]);

  const webBlocked = ai && !ai.enabled ? HDR.webAiOff : ai && !ai.webSearch ? HDR.webNoServer : null;

  return (
    <div className="hdr" role="group" aria-label="Note settings" data-testid="note-header">
      <div className="hdr-row">
        <PersonaPicker
          noteId={id}
          value={meta.personaId}
          onChange={(personaId) => void updateNoteMeta(id, { personaId }, { personaId: meta.personaId })}
        />
        <GoalEditor noteId={id} value={meta.goal} onSave={(goal) => void updateNoteMeta(id, { goal }, { goal: meta.goal })} />
        <ModePicker value={meta.readMode} onChange={(readMode) => void updateNoteMeta(id, { readMode }, { readMode: meta.readMode })} />
        <MarginMenu
          noteId={id}
          readMode={meta.readMode}
          onReadMode={(readMode, previous) => updateNoteMeta(id, { readMode }, { readMode: previous })}
        />
        <HeaderToggle
          testId="cowriter-toggle"
          label={HDR.cowriter}
          icon={<Pen />}
          on={meta.cowriter}
          hint={meta.cowriter ? HDR.cowriterOnHint : HDR.cowriterOffHint}
          onChange={(cowriter) => void updateNoteMeta(id, { cowriter }, { cowriter: meta.cowriter })}
        />
        <HeaderToggle
          testId="voice-toggle"
          label={HDR.voice}
          icon={<Voice />}
          on={meta.voiceEnabled}
          hint={meta.voiceEnabled ? HDR.voiceOnHint : HDR.voiceOffHint}
          onChange={(voiceEnabled) => void updateNoteMeta(id, { voiceEnabled }, { voiceEnabled: meta.voiceEnabled })}
        />
        <HeaderToggle
          testId="web-toggle"
          label={HDR.web}
          icon={<Globe />}
          on={meta.webEnabled}
          hint={meta.webEnabled ? HDR.webOnHint : HDR.webOffHint}
          disabledReason={webBlocked}
          onChange={(webEnabled) => void updateNoteMeta(id, { webEnabled }, { webEnabled: meta.webEnabled })}
        />
        <span className="hdr-spacer" />
        <button
          ref={shareBtn}
          type="button"
          className="hdr-btn"
          data-testid="share-button"
          aria-haspopup="dialog"
          aria-expanded={shareOpen}
          onClick={() => setShareOpen(true)}
        >
          <ShareIcon />
          <span className="hdr-btn-text">{HDR.share}</span>
        </button>
        <OverflowMenu
          noteId={id}
          title={meta.title}
          folderId={meta.folderId}
          editor={editor}
          wordsOnly={wordsOnly}
          onWordsOnly={(on) => setWordsOnly(id, on)}
          onMove={(folderId) => void updateNoteMeta(id, { folderId }, { folderId: meta.folderId })}
          onAnnounce={announce}
        />
      </div>

      {meta.cowriter && (
        <p className="hdr-chip" data-testid="cowriter-chip">
          <span>{HDR.cowriterChip}</span>
          <button type="button" className="hdr-chip-btn" onClick={() => void updateNoteMeta(id, { cowriter: false }, { cowriter: true })}>
            {HDR.cowriterOff}
          </button>
        </p>
      )}

      {wordsOnly && (
        <p className="hdr-chip" data-testid="words-only-chip">
          <span>{HDR.wordsOnlyChip}</span>
          <button type="button" className="hdr-chip-btn" onClick={() => setWordsOnly(id, false)}>
            {HDR.wordsOnlyShow}
          </button>
        </p>
      )}

      <p className="hdr-notice" role="status" aria-live="polite">
        {error ? HDR.saveFailed : notice}
      </p>

      {shareOpen && (
        <ShareDialog
          noteId={id}
          onClose={() => {
            setShareOpen(false);
            shareBtn.current?.focus();
          }}
        />
      )}
    </div>
  );
}
