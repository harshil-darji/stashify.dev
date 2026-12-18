// OWNER: S15 library-quickfind. Hidden-by-default sidebar: find (Mod-K), new note, all notes,
// 10 newest, folders (create/rename/delete, drag a note onto a folder), account menu
// (settings, export, "just my words", sign out).
//
// Keyboard: Mod-\ toggles (when the shell doesn't), Esc closes from inside, F2 renames the focused
// folder, Alt+↑/↓ reorders it, Delete asks to remove it.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { navigate, useRoute } from '../lib/router';
import { sessionStore } from '../state/session';
import { noteSession } from '../state/noteSession';
import { APP_NAME } from '../../../shared/brand';
import { PAGES } from '../../../shared/api';
import { ResizeHandle } from '../panes/ResizeHandle';
import type { Folder } from '../../../shared/types';
import { exportMarkdown, printPdf, downloadText } from '../share/exportNote';
import {
  createFolder, createNoteAndOpen, deleteFolder, displayTitle, libraryStore, moveFolder, moveNoteToFolder,
  refreshLibrary, renameFolder, reorderFolders,
} from '../library/libraryStore';
import { MenuButton, type MenuItem } from './Menu';
import { MOD } from './QuickFind';
import './sidebar.css';

const NOTE_MIME = 'application/x-lib-note';
const FOLDER_MIME = 'application/x-lib-folder';
const NARROW = 900;

export const libraryFolderHref = (folderId: string) => `${PAGES.library}?folder=${encodeURIComponent(folderId)}`;

const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < NARROW;

export function setSidebarOpen(open: boolean): void {
  sessionStore.patch({ sidebarOpen: open });
}

/** Follow an in-app link with the history router unless a modifier asks for a new tab. */
export function onAppLink(e: ReactMouseEvent, to: string, after?: () => void): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(to);
  after?.();
}

function fileSlug(title: string): string {
  const s = title.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return (s || 'note').slice(0, 60);
}

export function Sidebar() {
  const open = useStore(sessionStore, (s) => s.sidebarOpen);
  const signedIn = useStore(sessionStore, (s) => s.status === 'signedIn');
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Mod-\ toggles the sidebar unless another handler (the shell) already took the key.
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === '\\') {
        setTimeout(() => {
          if (!e.defaultPrevented) setSidebarOpen(!sessionStore.get().sidebarOpen);
        }, 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedIn]);

  // Let the page layout react (e.g. shift the column) without coupling to this component.
  useEffect(() => {
    const root = document.documentElement;
    if (open && signedIn) root.dataset.sidebar = 'open';
    else delete root.dataset.sidebar;
  }, [open, signedIn]);

  if (!signedIn) return null;
  return (
    <>
      {!open && (
        <button
          ref={toggleRef}
          type="button"
          className="lib-sb-toggle"
          aria-label="Show sidebar"
          aria-expanded={false}
          title={`Notes and folders (${MOD}\\)`}
          data-testid="sidebar-toggle"
          onClick={() => setSidebarOpen(true)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 4h11M2.5 8h11M2.5 12h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {open && <SidebarPanel onClose={() => { setSidebarOpen(false); setTimeout(() => toggleRef.current?.focus(), 0); }} />}
    </>
  );
}

function SidebarPanel({ onClose }: { onClose(): void }) {
  const folders = useStore(libraryStore, (s) => s.folders);
  const recent = useStore(libraryStore, (s) => s.recent);
  const loaded = useStore(libraryStore, (s) => s.loaded);
  const openNoteId = useStore(noteSession, (s) => s.noteId);
  const route = useRoute();
  const panelRef = useRef<HTMLElement>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void refreshLibrary();
    const onFocus = () => void refreshLibrary();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  // Keep "Recent" fresh as the writer moves between notes.
  useEffect(() => {
    void refreshLibrary();
  }, [openNoteId]);

  useEffect(() => {
    // Focus the panel's first control when opened by keyboard or button.
    panelRef.current?.querySelector<HTMLElement>('.lib-sb-close')?.focus();
  }, []);

  const afterNav = () => {
    if (isNarrow()) onClose();
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <>
      <div className="lib-sb-scrim" onClick={onClose} aria-hidden="true" />
      <aside ref={panelRef} className="lib-sb" data-testid="sidebar" aria-label="Notes and folders" onKeyDown={onKeyDown}>
        <div className="lib-sb-top">
          <a className="lib-sb-mark" href={PAGES.library} onClick={(e) => onAppLink(e, PAGES.library, afterNav)}>
            <span className="lib-sb-wordmark">{APP_NAME}</span>
            <span className="lib-sb-dot" aria-hidden="true" />
          </a>
          <button type="button" className="lib-sb-close lib-icon-btn" aria-label="Hide sidebar" title={`Hide (${MOD}\\)`} onClick={onClose}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>

        <nav className="lib-sb-actions" aria-label="Library">
          <button type="button" className="lib-sb-row" data-testid="sidebar-find" onClick={() => { sessionStore.patch({ quickFindOpen: true }); afterNav(); }}>
            <span>Find</span><kbd className="lib-sb-kbd">{MOD}K</kbd>
          </button>
          <button type="button" className="lib-sb-row" data-testid="sidebar-new-note" onClick={() => { void createNoteAndOpen({}); afterNav(); }}>
            <span>New note</span>
          </button>
          <a
            className={`lib-sb-row${route.name === 'library' ? ' is-current' : ''}`}
            href={PAGES.library}
            aria-current={route.name === 'library' ? 'page' : undefined}
            data-testid="sidebar-all-notes"
            onClick={(e) => onAppLink(e, PAGES.library, afterNav)}
          >
            <span>All notes</span>
          </a>
        </nav>

        <div className="lib-sb-scroll">
          <section className="lib-sb-section" aria-labelledby="lib-sb-recent">
            <h2 id="lib-sb-recent" className="lib-sb-heading">Recent</h2>
            {loaded && recent.length === 0 && <p className="lib-sb-empty">Nothing here yet.</p>}
            <ul className="lib-sb-list">
              {recent.map((n) => (
                <li key={n.id}>
                  <a
                    className={`lib-sb-note${n.id === openNoteId ? ' is-current' : ''}`}
                    href={PAGES.note(n.id)}
                    aria-current={n.id === openNoteId ? 'page' : undefined}
                    draggable
                    data-testid="sidebar-note"
                    onDragStart={(e) => {
                      e.dataTransfer.setData(NOTE_MIME, n.id);
                      e.dataTransfer.setData('text/plain', displayTitle(n.title));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onClick={(e) => onAppLink(e, PAGES.note(n.id), afterNav)}
                  >
                    {displayTitle(n.title)}
                  </a>
                </li>
              ))}
            </ul>
          </section>

          <section className="lib-sb-section" aria-labelledby="lib-sb-folders">
            <div className="lib-sb-heading-row">
              <h2 id="lib-sb-folders" className="lib-sb-heading">Folders</h2>
              <button type="button" className="lib-icon-btn lib-sb-add" aria-label="New folder" title="New folder" data-testid="sidebar-new-folder" onClick={() => setAdding(true)}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
              </button>
            </div>
            <ul className="lib-sb-list">
              {folders.map((f, i) => (
                <FolderRow key={f.id} folder={f} index={i} count={folders.length} current={route.name === 'library' && currentFolderParam() === f.id} afterNav={afterNav} />
              ))}
            </ul>
            {adding && (
              <InlineName
                label="New folder name"
                initial=""
                onDone={async (name) => {
                  setAdding(false);
                  if (name !== null && name.trim()) await createFolder(name);
                }}
              />
            )}
            {loaded && folders.length === 0 && !adding && (
              <p className="lib-sb-empty">Type “Folder / Name” in {MOD}K to file a note.</p>
            )}
          </section>
        </div>

        <AccountMenu onNavigate={afterNav} />
        <ResizeHandle pane="sidebar" grows="right" />
      </aside>
    </>
  );
}

function currentFolderParam(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('folder');
}

function InlineName(props: { label: string; initial: string; onDone(name: string | null): void }) {
  const [value, setValue] = useState(props.initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    props.onDone(v);
  };
  return (
    <input
      className="lib-sb-input"
      aria-label={props.label}
      data-testid="sidebar-folder-input"
      autoFocus
      maxLength={80}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(value); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      }}
      onBlur={() => finish(value.trim() ? value : null)}
    />
  );
}

function FolderRow({ folder, index, count, current, afterNav }: { folder: Folder; index: number; count: number; current: boolean; afterNav(): void }) {
  const [mode, setMode] = useState<'idle' | 'rename' | 'confirm'>('idle');
  const [over, setOver] = useState(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const href = libraryFolderHref(folder.id);

  const refocus = () => setTimeout(() => linkRef.current?.focus(), 0);

  const onDragOver = (e: DragEvent) => {
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(NOTE_MIME) || types.includes(FOLDER_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
    }
  };
  const onDrop = (e: DragEvent) => {
    setOver(false);
    const noteId = e.dataTransfer.getData(NOTE_MIME);
    const folderId = e.dataTransfer.getData(FOLDER_MIME);
    if (noteId) {
      e.preventDefault();
      void moveNoteToFolder(noteId, folder.id);
    } else if (folderId && folderId !== folder.id) {
      e.preventDefault();
      const list = reorderFolders(libraryStore.get().folders, folderId, 0);
      const from = list.findIndex((f) => f.id === folderId);
      const to = list.findIndex((f) => f.id === folder.id);
      if (from >= 0 && to >= 0) void moveFolder(folderId, to - from);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'F2') { e.preventDefault(); setMode('rename'); }
    else if (e.altKey && e.key === 'ArrowUp' && index > 0) { e.preventDefault(); void moveFolder(folder.id, -1).then(refocus); }
    else if (e.altKey && e.key === 'ArrowDown' && index < count - 1) { e.preventDefault(); void moveFolder(folder.id, 1).then(refocus); }
    else if (e.key === 'Delete') { e.preventDefault(); setMode('confirm'); }
  };

  if (mode === 'rename') {
    return (
      <li>
        <InlineName
          label={`Rename folder ${folder.name}`}
          initial={folder.name}
          onDone={async (name) => {
            setMode('idle');
            if (name !== null && name.trim() && name.trim() !== folder.name) await renameFolder(folder.id, name);
            refocus();
          }}
        />
      </li>
    );
  }

  if (mode === 'confirm') {
    return (
      <li className="lib-sb-confirm" role="group" aria-label={`Remove folder ${folder.name}?`}>
        <span>Remove “{folder.name}”? Its notes stay.</span>
        <span className="lib-sb-confirm-actions">
          <button type="button" className="lib-btn lib-btn-danger" autoFocus data-testid="sidebar-folder-confirm-delete" onClick={() => { setMode('idle'); void deleteFolder(folder.id); }}>Remove</button>
          <button type="button" className="lib-btn" onClick={() => { setMode('idle'); refocus(); }}>Cancel</button>
        </span>
      </li>
    );
  }

  const items: MenuItem[] = [
    { label: 'Rename', hint: 'F2', onSelect: () => setMode('rename'), testId: 'sidebar-folder-rename' },
    { label: 'Move up', hint: 'Alt ↑', disabled: index === 0, onSelect: () => void moveFolder(folder.id, -1) },
    { label: 'Move down', hint: 'Alt ↓', disabled: index >= count - 1, onSelect: () => void moveFolder(folder.id, 1) },
    { label: 'Remove folder', danger: true, onSelect: () => setMode('confirm'), testId: 'sidebar-folder-delete' },
  ];

  return (
    <li
      className={`lib-sb-folder${over ? ' is-over' : ''}`}
      draggable
      onDragStart={(e) => { e.dataTransfer.setData(FOLDER_MIME, folder.id); e.dataTransfer.effectAllowed = 'move'; }}
      onDragOver={onDragOver}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <a
        ref={linkRef}
        className={`lib-sb-note lib-sb-folder-link${current ? ' is-current' : ''}`}
        href={href}
        aria-current={current ? 'page' : undefined}
        aria-keyshortcuts="F2 Alt+ArrowUp Alt+ArrowDown Delete"
        data-testid="sidebar-folder"
        onKeyDown={onKeyDown}
        onClick={(e) => onAppLink(e, href, afterNav)}
      >
        <svg className="lib-sb-folder-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.2 1.5h5.8v6H2.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
        <span className="lib-sb-folder-name">{folder.name}</span>
      </a>
      <MenuButton label={`Folder actions for ${folder.name}`} items={items} className="lib-sb-folder-menu" testId="sidebar-folder-menu">
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="8" r="1.1" fill="currentColor" /><circle cx="8" cy="8" r="1.1" fill="currentColor" /><circle cx="12" cy="8" r="1.1" fill="currentColor" /></svg>
      </MenuButton>
    </li>
  );
}

function AccountMenu({ onNavigate }: { onNavigate(): void }) {
  const user = useStore(sessionStore, (s) => s.user);
  const displayName = useStore(sessionStore, (s) => s.displayName);
  const editor = useStore(noteSession, (s) => s.editor);
  const noteId = useStore(noteSession, (s) => s.noteId);
  const autoSignIn = useStore(sessionStore, (s) => s.auth?.autoSignIn === true);
  const name = displayName || user?.displayName || user?.email || 'Account';
  const initial = (name.trim()[0] ?? '?').toUpperCase();

  const titleNow = () => {
    const t = editor ? (noteSession.get().meta?.title ?? '') : '';
    return displayTitle(t);
  };
  const exportMd = (justMyWords: boolean) => {
    if (!editor) return;
    const title = titleNow();
    const md = exportMarkdown(editor, { title, justMyWords, withThoughts: !justMyWords });
    downloadText(`${fileSlug(title)}${justMyWords ? '-my-words' : ''}.md`, 'text/markdown', md);
  };

  const items: (MenuItem | 'divider')[] = [
    {
      label: 'Settings', hint: `${MOD},`, testId: 'account-settings',
      onSelect: () => { navigate(PAGES.settings() + (noteId ? `?from=${encodeURIComponent(noteId)}` : '')); onNavigate(); },
    },
    'divider',
    { label: 'Export as Markdown', disabled: !editor, onSelect: () => exportMd(false), testId: 'account-export' },
    { label: 'Export just my words', disabled: !editor, onSelect: () => exportMd(true), testId: 'account-export-words' },
    { label: 'Print or save as PDF', disabled: !editor, onSelect: () => { if (editor) printPdf(editor, { title: titleNow() }); } },
    // A device that signs in automatically has nothing to sign out of.
    ...(autoSignIn ? [] : [
      'divider' as const,
      {
        label: 'Sign out', testId: 'account-signout',
        onSelect: async () => {
          try { await api.signout(); } catch { /* signed out locally either way */ }
          sessionStore.patch({ status: 'signedOut', user: null, sidebarOpen: false, quickFindOpen: false });
          navigate(PAGES.signin, { replace: true });
        },
      },
    ]),
  ];

  return (
    <div className="lib-sb-account">
      <MenuButton label="Account and export" items={items} placement="up" className="lib-sb-account-menu" testId="account-menu">
        <span className="lib-sb-avatar" aria-hidden="true">{initial}</span>
        <span className="lib-sb-account-name">{name}</span>
      </MenuButton>
    </div>
  );
}
