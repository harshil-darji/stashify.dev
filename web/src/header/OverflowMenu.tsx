// OWNER: S10 note-header. The "⋯" menu: copy text, export (Markdown, HTML, PDF), the
// "only my words" view, duplicate, move to folder, delete (asks for a second click).
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { docText } from '../editor/docText';
import { downloadText, exportHtml, exportMarkdown, printPdf } from '../share/exportNote';
import { PAGES } from '../../../shared/api';
import { Y_TITLE_FIELD } from '../../../shared/doc';
import type { Folder } from '../../../shared/types';
import { HDR } from './copy';
import { Menu } from './Menu';
import { Check, Dots } from './icons';

/** The title as typed right now (Y.Text "title"), falling back to the saved meta title. */
export function liveTitle(editor: Editor | null, fallback: string): string {
  try {
    const ext = editor?.extensionManager?.extensions.find((e) => e.name === 'collaboration');
    const doc = (ext?.options as { document?: { getText?(name: string): { toString(): string } } } | undefined)?.document;
    const t = doc?.getText?.(Y_TITLE_FIELD)?.toString().trim();
    if (t) return t;
  } catch {
    /* editor not ready */
  }
  return fallback.trim() || HDR.untitled;
}

/** A safe, readable download name: keeps letters (any script), drops path and reserved characters. */
export function fileNameFor(title: string, ext: string): string {
  const base = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return `${base || HDR.untitled}.${ext}`;
}

export interface OverflowProps {
  noteId: string;
  title: string;
  folderId: string | null;
  editor: Editor | null;
  wordsOnly: boolean;
  onWordsOnly(on: boolean): void;
  onMove(folderId: string | null): void;
  onAnnounce(text: string): void;
}

export function OverflowMenu(p: OverflowProps) {
  return (
    <Menu testId="header-more" label={HDR.more} title={HDR.more} align="end" buttonClassName="hdr-icon-btn" menu={(close) => <Body {...p} close={close} />}>
      <Dots />
    </Menu>
  );
}

function Body(p: OverflowProps & { close(): void }) {
  const [view, setView] = useState<'main' | 'move'>('main');
  const [armed, setArmed] = useState(false);
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    root.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [view, folders]);

  useEffect(() => {
    if (view !== 'move' || folders) return;
    let alive = true;
    api
      .folders()
      .then((r) => alive && setFolders(r.folders))
      .catch(() => alive && setFolders([]));
    return () => {
      alive = false;
    };
  }, [view, folders]);

  const title = () => liveTitle(p.editor, p.title);
  const opts = () => ({ title: title(), justMyWords: p.wordsOnly, withThoughts: !p.wordsOnly });

  const copy = async () => {
    p.close();
    if (!p.editor) return;
    try {
      await navigator.clipboard.writeText(`${title()}\n\n${docText(p.editor)}`.trim() + '\n');
      p.onAnnounce(HDR.copied);
    } catch {
      p.onAnnounce(HDR.copyFailed);
    }
  };

  const exportAs = (kind: 'md' | 'html' | 'pdf') => {
    p.close();
    if (!p.editor) return;
    if (kind === 'pdf') return printPdf(p.editor, opts());
    if (kind === 'md') downloadText(fileNameFor(title(), 'md'), 'text/markdown;charset=utf-8', exportMarkdown(p.editor, opts()));
    else downloadText(fileNameFor(title(), 'html'), 'text/html;charset=utf-8', exportHtml(p.editor, opts()));
  };

  const duplicate = async () => {
    p.close();
    try {
      const r = await api.duplicateNote(p.noteId);
      navigate(PAGES.note(r.note.id));
    } catch {
      p.onAnnounce(HDR.saveFailed);
    }
  };

  const remove = async () => {
    if (!armed) return setArmed(true);
    p.close();
    try {
      await api.deleteNote(p.noteId);
      navigate(PAGES.library);
    } catch {
      p.onAnnounce(HDR.saveFailed);
    }
  };

  const noEditor = !p.editor;

  if (view === 'move') {
    return (
      <div className="hdr-list" ref={root}>
        <button type="button" role="menuitem" tabIndex={-1} className="hdr-item hdr-item-quiet" onClick={() => setView('main')}>
          <span className="hdr-item-mark" aria-hidden="true">‹</span>
          {HDR.moveBack}
        </button>
        <div className="hdr-sep" role="separator" />
        {folders === null && <p className="hdr-empty">{HDR.moveLoading}</p>}
        {folders !== null &&
          [{ id: null as string | null, name: HDR.moveNone }, ...folders].map((f) => {
            const on = f.id === p.folderId;
            return (
              <button
                key={f.id ?? '-'}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                tabIndex={-1}
                className="hdr-item"
                data-testid="header-move-option"
                onClick={() => {
                  if (!on) p.onMove(f.id);
                  p.close();
                }}
              >
                <span className="hdr-item-mark" aria-hidden="true">{on ? <Check /> : null}</span>
                {f.name}
              </button>
            );
          })}
        {folders !== null && folders.length === 0 && <p className="hdr-empty">{HDR.moveEmpty}</p>}
      </div>
    );
  }

  return (
    <div className="hdr-list" ref={root}>
      <Item testId="header-copy" disabled={noEditor} onClick={copy}>
        {HDR.copy}
      </Item>
      <div className="hdr-sep" role="separator" />
      <p className="hdr-group" aria-hidden="true">
        {HDR.exportGroup}
      </p>
      <Item testId="header-export-md" disabled={noEditor} onClick={() => exportAs('md')} label={`${HDR.exportGroup} ${HDR.exportMd}`}>
        {HDR.exportMd}
      </Item>
      <Item testId="header-export-html" disabled={noEditor} onClick={() => exportAs('html')} label={`${HDR.exportGroup} ${HDR.exportHtml}`}>
        {HDR.exportHtml}
      </Item>
      <Item testId="header-export-pdf" disabled={noEditor} onClick={() => exportAs('pdf')} label={`${HDR.exportGroup} ${HDR.exportPdf}`}>
        {HDR.exportPdf}
      </Item>
      <div className="hdr-sep" role="separator" />
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={p.wordsOnly}
        tabIndex={-1}
        className="hdr-item"
        data-testid="header-words-only"
        onClick={() => {
          p.onWordsOnly(!p.wordsOnly);
          p.close();
        }}
      >
        <span className="hdr-item-mark" aria-hidden="true">{p.wordsOnly ? <Check /> : null}</span>
        {HDR.wordsOnly}
      </button>
      <div className="hdr-sep" role="separator" />
      <Item testId="header-duplicate" onClick={duplicate}>
        {HDR.duplicate}
      </Item>
      <Item testId="header-move" onClick={() => setView('move')}>
        {HDR.move}
      </Item>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="hdr-item hdr-item-danger"
        data-testid="header-delete"
        data-armed={armed || undefined}
        onClick={remove}
        onBlur={() => setArmed(false)}
      >
        <span className="hdr-item-mark" aria-hidden="true" />
        {armed ? HDR.deleteConfirm : HDR.delete}
      </button>
    </div>
  );
}

function Item(p: { testId: string; disabled?: boolean; label?: string; onClick(): void; children: string }) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className="hdr-item"
      data-testid={p.testId}
      disabled={p.disabled}
      aria-label={p.label}
      onClick={p.onClick}
    >
      <span className="hdr-item-mark" aria-hidden="true" />
      {p.children}
    </button>
  );
}
