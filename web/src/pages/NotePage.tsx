// OWNER: S19 app-shell. Composes one note: header, title, editor, margin, chat, save status.
// Owns the noteSession lifecycle (reset on noteId change, load meta + thoughts, open NoteDoc).
// Local-first: when the server can't be reached the note still opens from this device's copy,
// and nothing about the AI ever stops the editor from mounting.
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { api, ApiError } from '../lib/api';
import { navigate } from '../lib/router';
import { initialNoteSession, noteSession, setActiveThought, upsertThoughts } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { refreshAiStatus, safeApply } from '../state/boot';
import { setChatOpen } from '../state/shell';
import { openNoteDoc, type NoteDoc } from '../sync/noteDoc';
import { SaveStatus } from '../sync/SaveStatus';
import { NoteEditor } from '../editor/Editor';
import { TitleInput } from '../editor/TitleInput';
import { Margin } from '../anchoring/Margin';
import { NoteHeader } from '../header/NoteHeader';
import { ChatPanel } from '../chat/ChatPanel';
import { ChatButton } from '../chat/ChatButton';
import { VoiceHint } from '../voice/VoiceHint';
import { useDictation } from '../voice/useDictation';
import { useReadAlong } from '../readalong/useReadAlong';
import { NamePrompt } from '../onboarding/NamePrompt';
import { AiNotice } from './AiNotice';
import { ReadingIndicator } from '../readalong/ReadingIndicator';
import { rememberLastNote } from './HomeRedirect';
import { PAGES } from '../../../shared/api';
import { APP_NAME } from '../../../shared/brand';
import type { NoteMeta, Prefs } from '../../../shared/types';
import './notePage.css';

export interface NotePageProps {
  noteId: string;
  focusThoughtId?: string;
}

type LoadState = 'loading' | 'ready' | 'missing' | 'failed';

/** Meta for a note opened from this device alone (server unreachable). Header edits retry later. */
export function offlineMeta(noteId: string, prefs: Prefs): NoteMeta {
  const now = Date.now();
  return {
    id: noteId, folderId: null, title: '', readMode: prefs.defaultMode, goal: '', personaId: null,
    webEnabled: prefs.webDefault, voiceEnabled: false, cowriter: false, isWelcome: false, revision: 0, createdAt: now, updatedAt: now,
  };
}

export function NotePage({ noteId, focusThoughtId }: NotePageProps) {
  const [openDoc, setDoc] = useState<NoteDoc | null>(null);
  // Never hand the previous note's doc to the next note's editor, even for one render.
  const doc = openDoc && openDoc.noteId === noteId ? openDoc : null;
  const [load, setLoad] = useState<LoadState>('loading');
  const columnRef = useRef<HTMLDivElement>(null);

  const meta = useStore(noteSession, (s) => s.meta);
  const editor = useStore(noteSession, (s) => s.editor);
  const chatOpen = useStore(noteSession, (s) => s.chatOpen);
  const prefs = useStore(sessionStore, (s) => s.prefs);
  const onboarded = useStore(sessionStore, (s) => s.onboarded);

  // ---- lifecycle: one NoteDoc per noteId ----
  useEffect(() => {
    let cancelled = false;
    let opened: NoteDoc | null = null;
    // The chat drawer stays as it was when moving between notes (S11 keeps it across reloads).
    noteSession.set({ ...initialNoteSession, noteId, chatOpen: noteSession.get().chatOpen });
    setDoc(null);
    setLoad('loading');

    void (async () => {
      let state: string | null = null;
      try {
        const [n, th] = await Promise.all([
          api.note(noteId),
          api.thoughts(noteId).catch(() => ({ thoughts: [] })),
        ]);
        if (cancelled) return;
        state = n.state;
        noteSession.patch({ meta: n.note });
        upsertThoughts(th.thoughts);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) {
          setLoad('missing');
          return;
        }
        if (e instanceof ApiError && e.status === 401) return; // the shell routes to sign-in
        // Network trouble or a server hiccup: open this device's copy and keep writing.
        noteSession.patch({ meta: offlineMeta(noteId, sessionStore.get().prefs) });
      }
      try {
        opened = openNoteDoc(noteId, state);
      } catch (e) {
        console.error('openNoteDoc failed', e);
        if (!cancelled) setLoad('failed');
        return;
      }
      if (cancelled) {
        opened.destroy();
        return;
      }
      await opened.whenLocalReady.catch(() => undefined);
      if (cancelled) return; // the cleanup below already flushed and destroyed it
      setDoc(opened);
      setLoad('ready');
      rememberLastNote(noteId);
    })();

    void refreshAiStatus();

    return () => {
      cancelled = true;
      const d = opened;
      if (d) {
        void d
          .flush()
          .catch(() => false)
          .finally(() => d.destroy());
      }
    };
  }, [noteId]);

  // ---- features that follow the open note ----
  useReadAlong(editor, meta);
  const { listening } = useDictation(editor, !!meta?.voiceEnabled);

  useEffect(() => {
    safeApply(prefs);
  }, [prefs]);

  useEffect(() => {
    const t = meta?.title?.trim();
    document.title = t ? `${t} · ${APP_NAME}` : APP_NAME;
    return () => {
      document.title = APP_NAME;
    };
  }, [meta?.title]);

  useFocusThought(noteId, focusThoughtId);

  if (load === 'missing') return <MissingNote />;
  if (load === 'failed') return <FailedNote />;

  return (
    <div className="np" data-chat={chatOpen ? 'open' : 'closed'} data-placement={prefs.placement}>
      <div className="np-top" role="toolbar" aria-label="Note">
        <div className="np-top-start">
          <ReadingIndicator />
        </div>
        <div className="np-top-end">
          <SaveStatus />
          <ChatButton />
        </div>
      </div>

      <AiNotice />

      <main className="np-page">
        <div className="np-sheet">
          <div className="np-column" ref={columnRef}>
            {!onboarded && <NamePrompt onDone={() => editor?.commands.focus()} />}
            {meta && <NoteHeader note={meta} />}
            {doc ? (
              <>
                <TitleInput ydoc={doc.ydoc} />
                <NoteEditor noteId={noteId} ydoc={doc.ydoc} placeholder="Start writing…" />
              </>
            ) : (
              <div className="np-skeleton" aria-busy="true" aria-label="Opening note">
                <span className="np-skeleton-title" />
                <span className="np-skeleton-line" />
                <span className="np-skeleton-line np-skeleton-short" />
              </div>
            )}
          </div>
          {doc && <Margin columnRef={columnRef} />}
        </div>
      </main>

      {chatOpen && (
        <div id="np-chat" className="np-chat">
          <ChatPanel noteId={noteId} onClose={() => setChatOpen(false)} />
        </div>
      )}
      {/* Always mounted: it also hosts auto-speak; it renders nothing while voice is off. */}
      <VoiceHint listening={listening} />
    </div>
  );
}

/** ?t=<thoughtId>: activate that thread once it is loaded (the margin scrolls it into view). */
function useFocusThought(noteId: string, thoughtId: string | undefined) {
  const done = useRef<string | null>(null);
  const known = useStore(noteSession, (s) => (thoughtId ? s.thoughts.some((t) => t.id === thoughtId) : false));
  useEffect(() => {
    if (!thoughtId || !known) return;
    const key = `${noteId}:${thoughtId}`;
    if (done.current === key) return;
    done.current = key;
    setActiveThought(thoughtId);
  }, [noteId, thoughtId, known]);
}

function MissingNote() {
  return (
    <main className="app-quiet">
      <div className="app-quiet-inner">
        <h1 className="app-quiet-title">This note isn’t here</h1>
        <p>It may have been deleted, or the link belongs to another account.</p>
        <button type="button" className="app-pill" onClick={() => navigate(PAGES.home)}>
          Back to your notes
        </button>
      </div>
    </main>
  );
}

function FailedNote() {
  return (
    <main className="app-quiet">
      <div className="app-quiet-inner">
        <h1 className="app-quiet-title">This note couldn’t open</h1>
        <p>Your text is safe on this device. Reloading usually helps.</p>
        <button type="button" className="app-pill" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    </main>
  );
}
