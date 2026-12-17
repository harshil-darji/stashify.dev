// OWNER: S16 share-export. Frozen exports used by S10 and S15 (account menu export).
// Everything is generated in the browser from the editor's current document.
import type { Editor } from '@tiptap/react';
import type { Thought } from '../../../shared/types';
import { noteSession } from '../state/noteSession';
import { sanitizeSvg } from '../diagrams/sanitizeSvg';
import { slugify, type DocNode } from './docModel';
import { docToMarkdown } from './toMarkdown';
import { docToStandaloneHtml } from './toHtml';

export interface ExportOptions {
  title: string;
  withThoughts?: boolean;
  justMyWords?: boolean;
  /** Margin notes to include (default: the open note's threads from noteSession). Added by S16. */
  thoughts?: Thought[];
}

function thoughtsFor(o: ExportOptions): Thought[] | null {
  if (o.justMyWords || !o.withThoughts) return null;
  return o.thoughts ?? noteSession.get().thoughts;
}

/** Absolute URLs for our own images, so the file still points at them outside the app. */
function absoluteSrc(src: string): string {
  return typeof window !== 'undefined' && window.location ? new URL(src, window.location.origin).href : src;
}

function editorDoc(editor: Editor): DocNode {
  return editor.getJSON() as DocNode;
}

export function exportMarkdown(editor: Editor, o: ExportOptions): string {
  return docToMarkdown(editorDoc(editor), { title: o.title, thoughts: thoughtsFor(o), imageSrc: absoluteSrc });
}

export function exportHtml(editor: Editor, o: ExportOptions): string {
  return docToStandaloneHtml(editorDoc(editor), {
    title: o.title,
    thoughts: thoughtsFor(o),
    imageSrc: absoluteSrc,
    sanitizeSvg,
    exportedAt: Date.now(),
    lang: typeof document !== 'undefined' ? document.documentElement.lang || undefined : undefined,
  });
}

/**
 * Like exportHtml, but our own images are embedded as data URLs so the file works offline.
 * Images that can't be fetched keep their absolute URL. Added by S16.
 */
export async function exportHtmlSelfContained(editor: Editor, o: ExportOptions): Promise<string> {
  const doc = editorDoc(editor);
  const srcs = new Set<string>();
  const walk = (n: DocNode) => {
    if (n.type === 'image' && typeof n.attrs?.src === 'string' && n.attrs.src.startsWith('/api/assets/')) srcs.add(n.attrs.src);
    (n.content ?? []).forEach(walk);
  };
  walk(doc);
  const inlined = new Map<string, string>();
  await Promise.all([...srcs].map(async (src) => {
    try {
      const res = await fetch(src, { credentials: 'same-origin' });
      if (!res.ok) return;
      const blob = await res.blob();
      if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) return;
      inlined.set(src.split('?')[0], await blobToDataUrl(blob));
    } catch { /* keep the URL */ }
  }));
  return docToStandaloneHtml(doc, {
    title: o.title,
    thoughts: thoughtsFor(o),
    imageSrc: (src) => inlined.get(src) ?? absoluteSrc(src),
    sanitizeSvg,
    exportedAt: Date.now(),
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Opens a print-styled window/iframe; the user saves as PDF from the print dialog. */
export function printPdf(editor: Editor, o: ExportOptions): void {
  const html = exportHtml(editor, o);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.title = 'Print view';
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', opacity: '0' });
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    window.setTimeout(() => frame.remove(), 500);
  };
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) { cleanup(); return; }
    w.addEventListener('afterprint', cleanup);
    // Give images a moment to decode before the print dialog snapshots the page.
    window.setTimeout(() => {
      try {
        w.focus();
        w.print();
      } finally {
        window.setTimeout(cleanup, 60_000);
      }
    }, 250);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

export function downloadText(filename: string, mime: string, text: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "My essay!" -> "my-essay.md". Added by S16. */
export function exportFilename(title: string, ext: 'md' | 'html'): string {
  return `${slugify(title)}.${ext}`;
}
