// OWNER: S15 library-quickfind. Mod-K palette: search titles + text, open, or create
// ("Folder / Name" files it), Mod-Backspace deletes the highlighted note (with undo toast).
//
// Keys: ↑/↓ move · Enter open (or create when the Create row is highlighted) · Mod-Enter always
// creates · Mod-Backspace deletes the highlighted note · Esc closes.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { sessionStore } from '../state/session';
import { PAGES } from '../../../shared/api';
import {
  createNoteAndOpen, deleteNoteWithUndo, displayTitle, libraryStore, refreshLibrary,
} from '../library/libraryStore';
import { createLabel, createRequestFor, highlightParts, parseQuickFind } from './parseQuickFind';
import { Toasts } from './Toasts';
import './sidebar.css';

export interface QuickFindNote {
  id: string;
  title: string;
  snippet: string;
  folderId: string | null;
}

export type QuickFindItem = { kind: 'note'; note: QuickFindNote } | { kind: 'create' };

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export const isModKey = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
/** Label for the platform's Mod key in hints. */
export const MOD = isMac ? '⌘' : 'Ctrl+';

/**
 * Order the palette rows. With an empty query: recent notes only. Otherwise the Create row comes
 * first unless a note's title already starts with what was typed (then Enter opens that note).
 */
export function arrangeItems(query: string, notes: QuickFindNote[], folderName: string | null, folderIdOf: (name: string) => string | null): QuickFindItem[] {
  const q = query.trim();
  const rows: QuickFindItem[] = notes.map((note) => ({ kind: 'note', note }));
  if (!q && !folderName) return rows;
  const parsedTitle = fold(q);
  const wantFolder = folderName ? folderIdOf(folderName) : undefined;
  const strong = notes.findIndex((n) => {
    if (!parsedTitle) return false;
    if (folderName !== null && n.folderId !== wantFolder) return false;
    return fold(n.title).startsWith(parsedTitle);
  });
  if (strong >= 0) {
    const [top] = rows.splice(strong, 1);
    return [top, ...rows, { kind: 'create' }];
  }
  return [{ kind: 'create' }, ...rows];
}

function openQuickFindSoon(): void {
  // Deferred + idempotent: if the shell's own Mod-K handler also runs, the palette still ends open.
  setTimeout(() => sessionStore.patch({ quickFindOpen: true }), 0);
}

export function QuickFind() {
  const open = useStore(sessionStore, (s) => s.quickFindOpen);
  const signedIn = useStore(sessionStore, (s) => s.status === 'signedIn');

  // Global Mod-K. preventDefault stops the browser's own search shortcut.
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: KeyboardEvent) => {
      if (isModKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openQuickFindSoon();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedIn]);

  return (
    <>
      {open && signedIn && <QuickFindPanel onClose={() => sessionStore.patch({ quickFindOpen: false })} />}
      <Toasts />
    </>
  );
}

function QuickFindPanel({ onClose }: { onClose(): void }) {
  const [raw, setRaw] = useState('');
  const [results, setResults] = useState<QuickFindNote[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const folders = useStore(libraryStore, (s) => s.folders);
  const recent = useStore(libraryStore, (s) => s.recent);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const restoreFocus = useRef<Element | null>(null);
  const seq = useRef(0);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const titleId = `${baseId}-title`;

  const parsed = useMemo(() => parseQuickFind(raw), [raw]);
  const searchText = parsed.folder ? parsed.title : parsed.query;

  useEffect(() => {
    restoreFocus.current = document.activeElement;
    inputRef.current?.focus();
    void refreshLibrary();
    return () => {
      const el = restoreFocus.current as HTMLElement | null;
      if (el && typeof el.focus === 'function' && el.isConnected) el.focus();
    };
  }, []);

  // Debounced server search; stale responses are ignored.
  useEffect(() => {
    const q = searchText.trim();
    const my = ++seq.current;
    if (!q) {
      setResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      api.search(q).then(
        (res) => {
          if (my !== seq.current) return;
          setResults(res.results.map((r) => ({ id: r.noteId, title: r.title, snippet: r.snippet, folderId: r.folderId })));
          setSearching(false);
        },
        () => {
          if (my !== seq.current) return;
          setResults([]);
          setSearching(false);
        },
      );
    }, 120);
    return () => clearTimeout(t);
  }, [searchText]);

  const folderIdOf = useCallback(
    (name: string) => folders.find((f) => fold(f.name) === fold(name))?.id ?? null,
    [folders],
  );

  const items = useMemo<QuickFindItem[]>(() => {
    if (!parsed.query) return recent.map((n) => ({ kind: 'note', note: { id: n.id, title: n.title, snippet: n.snippet, folderId: n.folderId } }));
    // Until the server answers, recent notes whose title starts with the text stand in, so a fast
    // Enter on an existing title opens it instead of creating a twin.
    const provisional = results ?? recent
      .filter((n) => parsed.title && fold(n.title).startsWith(fold(parsed.title)))
      .map((n) => ({ id: n.id, title: n.title, snippet: n.snippet, folderId: n.folderId }));
    return arrangeItems(parsed.title, provisional, parsed.folder, folderIdOf);
  }, [parsed, results, recent, folderIdOf]);

  useEffect(() => setActive(0), [items.length, raw]);
  const current = items[Math.min(active, items.length - 1)];

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const folderName = (id: string | null) => (id ? folders.find((f) => f.id === id)?.name ?? null : null);

  const openNote = (id: string) => {
    onClose();
    navigate(PAGES.note(id));
  };
  const create = () => {
    onClose();
    void createNoteAndOpen(createRequestFor(parsed, folders));
  };
  const remove = async (note: QuickFindNote) => {
    const ok = await deleteNoteWithUndo({ id: note.id, title: note.title });
    if (ok) setResults((r) => (r ? r.filter((x) => x.id !== note.id) : r));
    inputRef.current?.focus();
  };
  const choose = (item: QuickFindItem | undefined) => {
    if (!item) return;
    if (item.kind === 'create') create();
    else openNote(item.note.id);
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const n = items.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      if (n) setActive((a) => (a + 1) % n);
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      if (n) setActive((a) => (a - 1 + n) % n);
    } else if (e.key === 'Home' && n && e.altKey) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (isModKey(e)) {
        if (parsed.query) create();
      } else if (current) choose(current);
      else if (parsed.query) create();
    } else if (e.key === 'Backspace' && isModKey(e)) {
      if (current?.kind === 'note') {
        e.preventDefault();
        void remove(current.note);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault(); // focus stays in the box; rows are reached with the arrows
    }
  };

  const createInfo = createLabel(parsed, folders);
  const activeId = current ? `${baseId}-opt-${Math.min(active, items.length - 1)}` : undefined;
  const emptyQuery = !parsed.query;

  return (
    <div className="lib-qf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lib-qf" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="quick-find" onKeyDown={onKeyDown}>
        <h2 id={titleId} className="lib-visually-hidden">Find or create a note</h2>
        <div className="lib-qf-field">
          <svg className="lib-qf-icon" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className="lib-qf-input"
            data-testid="quick-find-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label="Find or create a note. Type Folder / Name to file it."
            placeholder="Find a note, or type a new name…"
            autoComplete="off"
            spellCheck={false}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />
        </div>
        <ul ref={listRef} id={listId} className="lib-qf-list" role="listbox" aria-label={emptyQuery ? 'Recent notes' : 'Matches'}>
          {emptyQuery && items.length > 0 && <li role="presentation" className="lib-qf-group">Recent</li>}
          {items.map((item, i) => {
            const selected = i === Math.min(active, items.length - 1);
            const id = `${baseId}-opt-${i}`;
            if (item.kind === 'create') {
              return (
                <li
                  key="create" id={id} role="option" aria-selected={selected} data-index={i}
                  data-testid="quick-find-item" data-kind="create"
                  className={`lib-qf-item lib-qf-create${selected ? ' is-active' : ''}`}
                  onMouseMove={() => setActive(i)} onClick={create}
                >
                  <span className="lib-qf-plus" aria-hidden="true">+</span>
                  <span className="lib-qf-main">
                    <span className="lib-qf-title">Create “{createInfo.title}”</span>
                    {createInfo.where && (
                      <span className="lib-qf-meta">in {createInfo.where}{createInfo.newFolder ? ' (new folder)' : ''}</span>
                    )}
                  </span>
                  <kbd className="lib-qf-kbd" aria-hidden="true">{i === 0 ? '↵' : `${MOD}↵`}</kbd>
                </li>
              );
            }
            const fname = folderName(item.note.folderId);
            return (
              <li
                key={item.note.id} id={id} role="option" aria-selected={selected} data-index={i}
                data-testid="quick-find-item" data-kind="note" data-note-id={item.note.id}
                className={`lib-qf-item${selected ? ' is-active' : ''}`}
                onMouseMove={() => setActive(i)} onClick={() => openNote(item.note.id)}
              >
                <span className="lib-qf-main">
                  <span className="lib-qf-title">
                    {highlightParts(displayTitle(item.note.title), searchText).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                  </span>
                  {item.note.snippet && !emptyQuery && (
                    <span className="lib-qf-snippet">
                      {highlightParts(item.note.snippet, searchText).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                    </span>
                  )}
                </span>
                {fname && <span className="lib-qf-folder">{fname}</span>}
              </li>
            );
          })}
          {!emptyQuery && !searching && results && results.length === 0 && (
            <li role="presentation" className="lib-qf-empty">No notes match. Press Enter to start one.</li>
          )}
          {emptyQuery && items.length === 0 && (
            <li role="presentation" className="lib-qf-empty">Type a name to start a note. “Folder / Name” files it.</li>
          )}
        </ul>
        <div className="lib-qf-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>{MOD}↵</kbd> create</span>
          <span><kbd>{MOD}⌫</kbd> delete</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
