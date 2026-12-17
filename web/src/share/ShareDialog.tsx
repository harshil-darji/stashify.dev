// OWNER: S16 share-export. Create/revoke a read-only link, "include margin notes" toggle,
// copy link; export buttons (Markdown, HTML, PDF via print) and copy as Markdown.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { ShareState } from '../../../shared/api';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import {
  downloadText, exportFilename, exportHtmlSelfContained, exportMarkdown, printPdf, type ExportOptions,
} from './exportNote';
import './share.css';

type Busy = null | 'load' | 'create' | 'update' | 'revoke';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ShareDialog(props: { noteId: string; onClose(): void }) {
  const { noteId, onClose } = props;
  const titleId = useId();
  const editor = useStore(noteSession, (s) => s.editor);
  const meta = useStore(noteSession, (s) => s.meta);
  const thoughtCount = useStore(noteSession, (s) => s.thoughts.filter((t) => t.status !== 'dismissed').length);
  const [state, setState] = useState<ShareState>({ share: null, url: null });
  const [withThoughts, setWithThoughts] = useState(false);
  const [busy, setBusy] = useState<Busy>('load');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportNotes, setExportNotes] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  // Load the current link.
  useEffect(() => {
    let live = true;
    setBusy('load');
    api.share(noteId).then(
      (s) => { if (!live) return; setState(s); setWithThoughts(s.share?.withThoughts ?? false); setBusy(null); },
      () => { if (!live) return; setError('Couldn’t check the link. Try again in a moment.'); setBusy(null); },
    );
    return () => { live = false; };
  }, [noteId]);

  // Focus in, and back to where it was on close.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLElement>('button, input')?.focus();
    return () => prev?.focus?.();
  }, []);

  const run = async (kind: Busy, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try { await fn(); } catch { setError('That didn’t work. Check your connection and try again.'); } finally { setBusy(null); }
  };

  const create = () => run('create', async () => {
    setState(await api.createShare(noteId, { withThoughts }));
  });

  const toggleThoughts = (next: boolean) => {
    setWithThoughts(next);
    if (!state.share) return;
    void run('update', async () => {
      setState(await api.createShare(noteId, { withThoughts: next }));
      setNotice(next ? 'Margin notes now show on the shared page.' : 'Margin notes are hidden on the shared page.');
    });
  };

  const revoke = () => run('revoke', async () => {
    await api.revokeShare(noteId);
    setState({ share: null, url: null });
    setNotice('Sharing stopped. The old link no longer opens.');
  });

  const copyLink = async () => {
    if (!state.url) return;
    if (await copyText(state.url)) setNotice('Link copied.');
    else { urlRef.current?.select(); setNotice('Press Ctrl+C or ⌘C to copy.'); }
  };

  const opts = (): ExportOptions => ({ title: meta?.title ?? '', withThoughts: exportNotes, justMyWords: !exportNotes });
  const title = meta?.title ?? '';

  const doMarkdown = () => {
    if (!editor) return;
    downloadText(exportFilename(title, 'md'), 'text/markdown', exportMarkdown(editor, opts()));
  };
  const doHtml = async () => {
    if (!editor) return;
    downloadText(exportFilename(title, 'html'), 'text/html', await exportHtmlSelfContained(editor, opts()));
  };
  const doPdf = () => { if (editor) printPdf(editor, opts()); };
  const doCopy = async () => {
    if (!editor) return;
    setNotice((await copyText(exportMarkdown(editor, opts()))) ? 'Note copied as Markdown.' : 'Copying isn’t allowed here.');
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab' || !panelRef.current) return;
    const items = [...panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href]')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const shared = Boolean(state.share && state.url);

  return (
    <div className="shr-dlg-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={panelRef}
        className="shr-dlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="share-dialog"
        onKeyDown={onKeyDown}
      >
        <div className="shr-dlg-head">
          <h2 id={titleId} className="shr-dlg-title">Share and export</h2>
          <button type="button" className="shr-dlg-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <section className="shr-dlg-section" aria-label="Read-only link">
          <h3 className="shr-dlg-sub">Read-only link</h3>
          <p className="shr-dlg-help">
            {shared
              ? 'Anyone with this link can read the note. They can’t edit it, and it stays out of search engines.'
              : 'Make a link anyone can read, without signing in. You can stop sharing whenever you like.'}
          </p>

          <label className="shr-dlg-check">
            <input
              type="checkbox"
              checked={withThoughts}
              disabled={busy === 'load' || busy === 'update'}
              onChange={(e) => toggleThoughts(e.target.checked)}
              data-testid="share-with-thoughts"
            />
            <span>Include margin notes{thoughtCount ? ` (${thoughtCount})` : ''}</span>
          </label>

          {shared ? (
            <>
              <div className="shr-dlg-row">
                <input
                  ref={urlRef}
                  className="shr-dlg-url"
                  readOnly
                  value={state.url ?? ''}
                  aria-label="Share link"
                  onFocus={(e) => e.target.select()}
                  data-testid="share-url"
                />
                <button type="button" className="shr-dlg-btn is-primary" onClick={copyLink} data-testid="share-copy">Copy link</button>
              </div>
              <div className="shr-dlg-row">
                <a className="shr-dlg-link" href={state.url ?? undefined} target="_blank" rel="noopener noreferrer">Open the shared page</a>
                <button type="button" className="shr-dlg-btn is-quiet" onClick={revoke} disabled={busy !== null} data-testid="share-revoke">
                  Stop sharing
                </button>
              </div>
            </>
          ) : (
            <div className="shr-dlg-row">
              <button
                type="button"
                className="shr-dlg-btn is-primary"
                onClick={create}
                disabled={busy !== null}
                data-testid="share-create"
              >
                {busy === 'create' ? 'Making link…' : 'Make a link'}
              </button>
            </div>
          )}
        </section>

        <section className="shr-dlg-section" aria-label="Export">
          <h3 className="shr-dlg-sub">Export</h3>
          <fieldset className="shr-dlg-choice">
            <legend className="shr-dlg-help">What to include</legend>
            <label><input type="radio" name="shr-export" checked={!exportNotes} onChange={() => setExportNotes(false)} /> Just my words</label>
            <label>
              <input type="radio" name="shr-export" checked={exportNotes} onChange={() => setExportNotes(true)} data-testid="export-with-notes" />
              {' '}My words and the margin notes
            </label>
          </fieldset>
          <div className="shr-dlg-row is-wrap">
            <button type="button" className="shr-dlg-btn" onClick={doMarkdown} disabled={!editor} data-testid="export-markdown">Markdown</button>
            <button type="button" className="shr-dlg-btn" onClick={() => void doHtml()} disabled={!editor} data-testid="export-html">Web page</button>
            <button type="button" className="shr-dlg-btn" onClick={doPdf} disabled={!editor} data-testid="export-pdf">PDF</button>
            <button type="button" className="shr-dlg-btn is-quiet" onClick={() => void doCopy()} disabled={!editor} data-testid="export-copy">Copy as Markdown</button>
          </div>
          <p className="shr-dlg-help">PDF opens your browser’s print window. Choose “Save as PDF” there.</p>
        </section>

        <p className="shr-dlg-status" role="status" aria-live="polite">{error ?? notice ?? ''}</p>
      </div>
    </div>
  );
}
