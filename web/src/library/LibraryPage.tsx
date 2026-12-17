// OWNER: S15 library-quickfind. All notes: search, sort (edited / A–Z), folder chips, paging.
// URL: /library?folder=<id|none>&sort=title&q=… (so the sidebar can link straight to a folder).
// Keys: "/" focuses search · ↑/↓ move between notes · Delete removes the focused note (undo).
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { navigate, useLocation } from '../lib/router';
import { PAGES, type NoteListQuery } from '../../../shared/api';
import type { NoteSummary } from '../../../shared/types';
import {
  createNoteAndOpen, deleteNoteWithUndo, displayTitle, libraryStore, moveNoteToFolder, refreshLibrary,
} from './libraryStore';
import { onAppLink } from '../sidebar/Sidebar';
import { highlightParts } from '../sidebar/parseQuickFind';
import './library.css';

export const PAGE_SIZE = 30;
export type LibrarySort = NonNullable<NoteListQuery['sort']>;

export interface LibraryParams {
  folder: string | null; // folder id, 'none', or null = all
  sort: LibrarySort;
  q: string;
}

export function readLibraryParams(search: string): LibraryParams {
  const p = new URLSearchParams(search);
  const sort = p.get('sort') === 'title' ? 'title' : 'edited';
  return { folder: p.get('folder') || null, sort, q: p.get('q') ?? '' };
}

export function libraryHref(params: LibraryParams): string {
  const p = new URLSearchParams();
  if (params.folder) p.set('folder', params.folder);
  if (params.sort === 'title') p.set('sort', 'title');
  if (params.q.trim()) p.set('q', params.q.trim());
  const s = p.toString();
  return s ? `${PAGES.library}?${s}` : PAGES.library;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const yearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function editedLabel(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return 'yesterday';
  if (day < 7) return `${day} days ago`;
  const d = new Date(at);
  return d.getFullYear() === new Date(now).getFullYear() ? dateFmt.format(d) : yearFmt.format(d);
}

export function LibraryPage() {
  const loc = useLocation();
  const search = loc.includes('?') ? loc.slice(loc.indexOf('?')) : '';
  const params = readLibraryParams(search);
  const folders = useStore(libraryStore, (s) => s.folders);
  const version = useStore(libraryStore, (s) => s.version);

  const [q, setQ] = useState(params.q);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    document.title = 'All notes';
    void refreshLibrary();
  }, []);

  // Keep the box in step with the URL (back/forward).
  useEffect(() => {
    if (params.q.trim() !== q.trim()) setQ(params.q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.q]);

  // Debounce typing into the URL (replace, so history isn't flooded).
  useEffect(() => {
    if (q.trim() === params.q.trim()) return;
    const t = setTimeout(() => navigate(libraryHref({ ...params, q }), { replace: true }), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const query = (cur: string | null): NoteListQuery => ({
    sort: params.sort,
    folderId: params.folder ?? undefined,
    q: params.q.trim() || undefined,
    limit: PAGE_SIZE,
    cursor: cur ?? undefined,
  });

  // First page whenever the filters change or notes change elsewhere.
  useEffect(() => {
    const my = ++seq.current;
    setState('loading');
    api.notes(query(null)).then(
      (res) => {
        if (my !== seq.current) return;
        setNotes(res.notes);
        setTotal(res.total);
        setCursor(res.nextCursor);
        setState('ready');
      },
      () => {
        if (my !== seq.current) return;
        setState('error');
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.folder, params.sort, params.q, version]);

  const loadMore = async () => {
    if (!cursor || more) return;
    setMore(true);
    const my = seq.current;
    try {
      const res = await api.notes(query(cursor));
      if (my !== seq.current) return;
      setNotes((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...res.notes.filter((n) => !seen.has(n.id))];
      });
      setCursor(res.nextCursor);
      setTotal(res.total);
    } catch {
      /* keep what we have; the button stays */
    } finally {
      setMore(false);
    }
  };

  // "/" focuses search (when not typing somewhere else).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const setParams = (p: Partial<LibraryParams>) => navigate(libraryHref({ ...params, q, ...p }), { replace: true });

  const folderName = (id: string | null) => (id ? folders.find((f) => f.id === id)?.name ?? null : null);
  const activeFolderName = params.folder === 'none' ? 'No folder' : folderName(params.folder);

  const focusRow = (i: number) => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>('.lib-row-link');
    if (rows && rows.length) rows[Math.max(0, Math.min(rows.length - 1, i))].focus();
  };

  const onRowKey = (e: ReactKeyboardEvent, i: number, n: NoteSummary) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(i + 1); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (i === 0) searchRef.current?.focus();
      else focusRow(i - 1);
    } else if (e.key === 'Delete' || ((e.metaKey || e.ctrlKey) && e.key === 'Backspace')) {
      e.preventDefault();
      void remove(n, i);
    }
  };

  const remove = async (n: NoteSummary, i?: number) => {
    const ok = await deleteNoteWithUndo({ id: n.id, title: n.title });
    if (ok) {
      setNotes((prev) => prev.filter((x) => x.id !== n.id));
      setTotal((t) => Math.max(0, t - 1));
      if (i !== undefined) setTimeout(() => focusRow(i), 0);
    }
  };

  const heading = activeFolderName ?? 'All notes';
  const hasFilters = Boolean(params.folder || params.q.trim());

  return (
    <main className="lib-page" aria-labelledby="lib-heading">
      <header className="lib-head">
        <div className="lib-head-row">
          <h1 id="lib-heading" className="lib-title">{heading}</h1>
          <button type="button" className="lib-btn lib-btn-primary" data-testid="library-new-note" onClick={() => void createNoteAndOpen(params.folder && params.folder !== 'none' ? { folderId: params.folder } : {})}>
            New note
          </button>
        </div>

        <div className="lib-search">
          <svg className="lib-search-icon" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            type="search"
            className="lib-search-input"
            data-testid="library-search"
            aria-label="Search notes"
            placeholder="Search notes  /"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(0); }
              else if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); }
            }}
          />
        </div>

        <div className="lib-controls">
          <div className="lib-chips" role="group" aria-label="Filter by folder" data-testid="library-folder-chips">
            <Chip label="All" pressed={!params.folder} onClick={() => setParams({ folder: null })} />
            {folders.map((f) => (
              <Chip key={f.id} label={f.name} pressed={params.folder === f.id} onClick={() => setParams({ folder: params.folder === f.id ? null : f.id })} />
            ))}
            {folders.length > 0 && <Chip label="No folder" pressed={params.folder === 'none'} onClick={() => setParams({ folder: params.folder === 'none' ? null : 'none' })} />}
          </div>
          <div className="lib-sort" role="group" aria-label="Sort notes" data-testid="library-sort">
            <button type="button" className="lib-sort-btn" aria-pressed={params.sort === 'edited'} data-testid="library-sort-edited" onClick={() => setParams({ sort: 'edited' })}>Edited</button>
            <button type="button" className="lib-sort-btn" aria-pressed={params.sort === 'title'} data-testid="library-sort-title" onClick={() => setParams({ sort: 'title' })}>A–Z</button>
          </div>
        </div>
      </header>

      <p className="lib-count" role="status" aria-live="polite">
        {state === 'loading' ? 'Loading…' : state === 'error' ? 'Notes could not be loaded. They are safe; try again in a moment.' : countLabel(total, hasFilters)}
      </p>

      {state === 'ready' && notes.length === 0 && (
        <div className="lib-empty">
          {hasFilters ? (
            <p>Nothing matches. <button type="button" className="lib-link" onClick={() => { setQ(''); navigate(libraryHref({ folder: null, sort: params.sort, q: '' }), { replace: true }); }}>Clear filters</button></p>
          ) : (
            <p>No notes yet. Start one, or press <kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>K</kbd> and type a name.</p>
          )}
        </div>
      )}

      <ul ref={listRef} className="lib-list" data-testid="library-list" aria-label="Notes">
        {notes.map((n, i) => {
          const fname = folderName(n.folderId);
          return (
            <li key={n.id} className="lib-row" data-testid="library-note" data-note-id={n.id}>
              <a
                className="lib-row-link"
                href={PAGES.note(n.id)}
                onClick={(e) => onAppLink(e, PAGES.note(n.id))}
                onKeyDown={(e) => onRowKey(e, i, n)}
                aria-keyshortcuts="Delete"
              >
                <span className="lib-row-title">
                  {highlightParts(displayTitle(n.title), params.q).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                </span>
                {n.snippet && (
                  <span className="lib-row-snippet">
                    {highlightParts(n.snippet, params.q).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                  </span>
                )}
                <span className="lib-row-meta">
                  <span>{editedLabel(n.updatedAt)}</span>
                  {fname && !params.folder && <span className="lib-row-folder">{fname}</span>}
                  {n.openThoughts > 0 && <span className="lib-row-threads">{n.openThoughts} open {n.openThoughts === 1 ? 'note' : 'notes'} in the margin</span>}
                </span>
              </a>
              <div className="lib-row-actions">
                <label className="lib-visually-hidden" htmlFor={`lib-move-${n.id}`}>Move “{displayTitle(n.title)}” to folder</label>
                <select
                  id={`lib-move-${n.id}`}
                  className="lib-row-move"
                  value={n.folderId ?? ''}
                  onChange={async (e) => {
                    const target = e.target.value || null;
                    if (await moveNoteToFolder(n.id, target)) {
                      setNotes((prev) => prev.map((x) => (x.id === n.id ? { ...x, folderId: target } : x)));
                    }
                  }}
                >
                  <option value="">No folder</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <button type="button" className="lib-icon-btn lib-row-delete" aria-label={`Delete “${displayTitle(n.title)}”`} title="Delete (undo for 5 s)" data-testid="library-delete" onClick={() => void remove(n)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.6 8h4.8l.6-8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {cursor && state === 'ready' && (
        <div className="lib-more">
          <button type="button" className="lib-btn" data-testid="library-more" disabled={more} onClick={() => void loadMore()}>
            {more ? 'Loading…' : `Show more (${Math.max(0, total - notes.length)} left)`}
          </button>
        </div>
      )}
    </main>
  );
}

function countLabel(total: number, filtered: boolean): string {
  if (total === 0) return filtered ? 'No matches' : '';
  const word = total === 1 ? 'note' : 'notes';
  return filtered ? `${total} ${word} match` : `${total} ${word}`;
}

function Chip({ label, pressed, onClick }: { label: string; pressed: boolean; onClick(): void }) {
  return (
    <button type="button" className="lib-chip" aria-pressed={pressed} data-testid="library-chip" onClick={onClick}>
      {label}
    </button>
  );
}
