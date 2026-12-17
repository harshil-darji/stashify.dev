// OWNER: S19 app-shell. "/" -> most recently edited note, or seed the welcome note first time.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { PAGES } from '../../../shared/api';
import { STORAGE_PREFIX } from '../../../shared/brand';

const LAST_NOTE_KEY = `${STORAGE_PREFIX}:last-note`;

/** Remember the note open on this device (the offline fallback for "/"). */
export function rememberLastNote(noteId: string): void {
  try {
    localStorage.setItem(LAST_NOTE_KEY, noteId);
  } catch {
    /* fine */
  }
}
function lastNote(): string | null {
  try {
    return localStorage.getItem(LAST_NOTE_KEY);
  } catch {
    return null;
  }
}

/**
 * Which note "/" opens: the newest edited one; with no notes, the welcome note the first time;
 * after that (the welcome note was deleted), a fresh blank note.
 */
export async function pickHomeNote(): Promise<string> {
  const list = await api.notes({ sort: 'edited', limit: 1 });
  if (list.notes[0]) return list.notes[0].id;
  const welcome = await api.welcome();
  if (welcome.created) return welcome.note.id;
  const blank = await api.createNote({});
  return blank.note.id;
}

// StrictMode runs effects twice in development; one lookup is enough.
let inflight: Promise<string> | null = null;

export function HomeRedirect() {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const p = (inflight ??= pickHomeNote().finally(() => {
      inflight = null;
    }));
    p.then(
      (id) => {
        if (live) navigate(PAGES.note(id), { replace: true });
      },
      () => {
        if (!live) return;
        const last = lastNote();
        if (last) navigate(PAGES.note(last), { replace: true });
        else setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  if (!failed) return <div className="app-quiet" aria-busy="true" />;
  return (
    <main className="app-quiet">
      <div className="app-quiet-inner">
        <h1 className="app-quiet-title">Can’t reach your notes</h1>
        <p>The server didn’t answer. Nothing you wrote is lost.</p>
        <button
          type="button"
          className="app-pill"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
    </main>
  );
}
