// OWNER: S16 share-export. Note -> standalone HTML (also the source of the PDF print view).
// Every piece of text is escaped; links and images pass an allow-list; the file carries a
// CSP that forbids scripts, so even a mistake here cannot run code when the file is opened.
import katex from 'katex';
import { APP_NAME, AI_CALL_NAME } from '../../../shared/brand';
import type { Thought, ThoughtMessage } from '../../../shared/types';
import {
  anchorThoughts, exportableThoughts, inlineText, safeHref, safeImageSrc, segmentInline,
  type Anchoring, type DocMark, type DocNode,
} from './docModel';

export interface HtmlOptions {
  title: string;
  thoughts?: Thought[] | null;
  imageSrc?: (src: string) => string;
  /** Sanitiser for diagram SVG (the browser passes S13's sanitizeSvg). Without one, sketches are omitted. */
  sanitizeSvg?: (svg: string) => string | null;
  meLabel?: string;
  /** Footer line date (ms). */
  exportedAt?: number;
  lang?: string;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]);

function math(latex: string, display: boolean): string {
  try {
    return katex.renderToString(latex, { output: 'mathml', throwOnError: false, displayMode: display, trust: false, strict: 'ignore' });
  } catch {
    return `<code class="math">${escapeHtml(latex)}</code>`;
  }
}

interface Ctx { anchoring: Anchoring | null; imageSrc?: (src: string) => string }

function marked(inner: string, marks: DocMark[]): string {
  let s = inner;
  const order = ['code', 'bold', 'italic', 'underline', 'strike', 'highlight', 'link'];
  const sorted = [...marks].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  for (const m of sorted) {
    switch (m.type) {
      case 'code': s = `<code>${s}</code>`; break;
      case 'bold': s = `<strong>${s}</strong>`; break;
      case 'italic': s = `<em>${s}</em>`; break;
      case 'underline': s = `<u>${s}</u>`; break;
      case 'strike': s = `<s>${s}</s>`; break;
      case 'highlight': s = `<mark class="hl">${s}</mark>`; break;
      case 'link': {
        const href = safeHref(m.attrs?.href);
        if (href) s = `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow">${s}</a>`;
        break;
      }
      default: break;
    }
  }
  return s;
}

function leaf(n: DocNode, c: Ctx): string {
  switch (n.type) {
    case 'hardBreak': return '<br>';
    case 'inlineMath': return math(String(n.attrs?.latex ?? ''), false);
    case 'image': {
      const src = safeImageSrc(n.attrs?.src, c.imageSrc);
      const alt = escapeHtml(String(n.attrs?.alt ?? ''));
      return src ? `<img src="${escapeHtml(src)}" alt="${alt}">` : alt;
    }
    default: return escapeHtml(inlineText(n));
  }
}

function inline(block: DocNode, c: Ctx): string {
  const anchors = c.anchoring?.byBlock.get(block) ?? [];
  let out = '';
  for (const s of segmentInline(block, anchors)) {
    if (s.kind === 'end') {
      out += `<sup class="fn-ref"><a href="#note-${s.anchor.n}" id="ref-${s.anchor.n}">${s.anchor.n}</a></sup>`;
      continue;
    }
    let piece = s.kind === 'leaf' ? leaf(s.node, c) : marked(escapeHtml(s.text), s.marks);
    if (s.anchors.length) piece = `<mark class="anchor">${piece}</mark>`;
    out += piece;
  }
  return out;
}

const cellAttrs = (n: DocNode): string => {
  const a: string[] = [];
  const cs = Number(n.attrs?.colspan ?? 1);
  const rs = Number(n.attrs?.rowspan ?? 1);
  if (Number.isInteger(cs) && cs > 1 && cs < 100) a.push(` colspan="${cs}"`);
  if (Number.isInteger(rs) && rs > 1 && rs < 100) a.push(` rowspan="${rs}"`);
  return a.join('');
};

function children(n: DocNode, c: Ctx): string {
  return (n.content ?? []).map((k) => node(k, c)).join('\n');
}

function node(n: DocNode, c: Ctx): string {
  switch (n.type) {
    case 'paragraph': return `<p>${inline(n, c)}</p>`;
    case 'heading': {
      const l = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1) || 1));
      return `<h${l}>${inline(n, c)}</h${l}>`;
    }
    case 'blockquote': return `<blockquote>\n${children(n, c)}\n</blockquote>`;
    case 'bulletList': return `<ul>\n${children(n, c)}\n</ul>`;
    case 'orderedList': {
      const start = Number(n.attrs?.start ?? 1);
      return `<ol${Number.isInteger(start) && start !== 1 ? ` start="${start}"` : ''}>\n${children(n, c)}\n</ol>`;
    }
    case 'listItem': return `<li>${children(n, c)}</li>`;
    case 'taskList': return `<ul class="task-list">\n${children(n, c)}\n</ul>`;
    case 'taskItem': {
      const checked = n.attrs?.checked ? ' checked' : '';
      return `<li class="task"><input type="checkbox" disabled${checked} aria-label="${checked ? 'Done' : 'Not done'}"> ${children(n, c)}</li>`;
    }
    case 'codeBlock': {
      const lang = String(n.attrs?.language ?? '').replace(/[^\w+#.-]/g, '');
      const anchors = c.anchoring?.byBlock.get(n) ?? [];
      const refs = anchors.map((a) => `<sup class="fn-ref"><a href="#note-${a.n}" id="ref-${a.n}">${a.n}</a></sup>`).join('');
      return `<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml((n.content ?? []).map(inlineText).join(''))}</code></pre>${refs}`;
    }
    case 'blockMath': return `<div class="math-block">${math(String(n.attrs?.latex ?? ''), true)}</div>`;
    case 'horizontalRule': return '<hr>';
    case 'image': return `<p>${leaf(n, c)}</p>`;
    case 'table': {
      const rows = n.content ?? [];
      const headFirst = rows[0]?.content?.every((cell) => cell.type === 'tableHeader') ?? false;
      const row = (r: DocNode) => `<tr>${(r.content ?? []).map((cell) => {
        const tag = cell.type === 'tableHeader' ? 'th' : 'td';
        return `<${tag}${cellAttrs(cell)}>${children(cell, c)}</${tag}>`;
      }).join('')}</tr>`;
      const head = headFirst ? `<thead>${row(rows[0])}</thead>` : '';
      const body = (headFirst ? rows.slice(1) : rows).map(row).join('\n');
      return `<table>${head}<tbody>\n${body}\n</tbody></table>`;
    }
    default:
      if (n.content) return children(n, c);
      return escapeHtml(inlineText(n));
  }
}

function aiTextHtml(m: ThoughtMessage): string {
  const sources = new Map(m.sources.filter((s) => /^https?:\/\//i.test(s.url)).map((s) => [s.n, s]));
  return m.text.trim().split(/\n{2,}/).map((para) => {
    const body = escapeHtml(para)
      .replace(/\n/g, '<br>')
      .replace(/\[(\d{1,3})\]/g, (all, d: string) => {
        const s = sources.get(Number(d));
        return s ? `<sup><a href="${escapeHtml(s.url)}" rel="noopener noreferrer nofollow">${d}</a></sup>` : all;
      });
    return `<p>${body}</p>`;
  }).join('');
}

function noteItem(t: Thought, n: number | null, o: HtmlOptions): string {
  const me = o.meLabel ?? 'Me';
  const msgs = t.messages.map((m) => {
    const who = m.author === 'ai' ? AI_CALL_NAME : me;
    const cls = m.author === 'ai' ? 'msg ai' : 'msg me';
    let svg = '';
    if (m.svg) {
      const clean = o.sanitizeSvg ? o.sanitizeSvg(m.svg) : null;
      svg = clean ? `<figure class="sketch">${clean}</figure>` : '<p class="faint">(a sketch)</p>';
    }
    const text = m.text.trim() ? (m.author === 'ai' ? aiTextHtml(m) : `<p>${escapeHtml(m.text.trim()).replace(/\n/g, '<br>')}</p>`) : '';
    return `<div class="${cls}"><span class="who">${escapeHtml(who)}</span>${text}${svg}</div>`;
  }).join('');
  const back = n !== null ? ` <a class="back" href="#ref-${n}" aria-label="Back to the text">&#8617;</a>` : '';
  const resolved = t.status === 'resolved' ? '<span class="faint"> · resolved</span>' : '';
  return `<li${n !== null ? ` id="note-${n}"` : ''}><blockquote class="quote">${escapeHtml(t.quote)}${back}${resolved}</blockquote>${msgs}</li>`;
}

/** The note body (and its notes section) as an HTML fragment. */
export function docToHtmlFragment(doc: DocNode, o: HtmlOptions): string {
  const thoughts = o.thoughts ? exportableThoughts(o.thoughts) : null;
  const anchoring = thoughts && thoughts.length ? anchorThoughts(doc, thoughts) : null;
  const c: Ctx = { anchoring, imageSrc: o.imageSrc };
  const parts = [`<h1 class="note-title">${escapeHtml(o.title.trim() || 'Untitled')}</h1>`, children(doc, c)];
  if (anchoring && (anchoring.ordered.length || anchoring.unanchored.length)) {
    const items = anchoring.ordered.map((a) => noteItem(a.thought, a.n, o)).join('\n');
    parts.push(`<section class="margin-notes" aria-label="Margin notes"><h2>Margin notes</h2><ol>\n${items}\n</ol></section>`);
    if (anchoring.unanchored.length) {
      parts.push(`<section class="margin-notes"><h2>Notes on text that has since changed</h2><ul>${anchoring.unanchored.map((t) => noteItem(t, null, o)).join('\n')}</ul></section>`);
    }
  }
  return parts.join('\n');
}

/** Paper-like print and screen styles. System colours only, so it follows the reader's theme. */
export const EXPORT_CSS = `
:root { color-scheme: light dark; --ink: CanvasText; --graphite: GrayText; --faint: GrayText; --anchor: GrayText;
  --ai-ink: CanvasText; --paper-raised: Canvas; --font-voice: Georgia, 'Iowan Old Style', serif;
  --font-sans: system-ui, -apple-system, 'Segoe UI', sans-serif; }
html { background: Canvas; color: CanvasText; }
body { margin: 0 auto; max-width: 680px; padding: 48px 24px 64px; font: 17px/1.75 var(--font-sans); }
.note-title { font-size: 38px; line-height: 1.2; font-weight: 600; letter-spacing: -0.015em; margin: 0 0 24px; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.6em 0 0.4em; }
p { margin: 0 0 0.9em; }
a { color: inherit; }
blockquote { margin: 0 0 1em; padding-left: 1em; border-left: 2px solid GrayText; color: GrayText; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px 14px; border: 1px solid GrayText; border-radius: 8px; font-size: 14px; }
code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 0.9em; }
table { border-collapse: collapse; margin: 0 0 1em; width: 100%; }
th, td { border: 1px solid GrayText; padding: 6px 10px; text-align: left; vertical-align: top; }
th p, td p { margin: 0; }
img { max-width: 100%; height: auto; }
ul.task-list { list-style: none; padding-left: 0.4em; }
li.task > p { display: inline; }
mark.anchor { background: transparent; text-decoration: underline dotted GrayText 1.5px; text-underline-offset: 4px; }
mark.hl { background: Mark; color: MarkText; }
sup.fn-ref a { text-decoration: none; font-size: 0.75em; padding-left: 1px; }
.math-block { overflow-x: auto; margin: 0 0 1em; }
.margin-notes { margin-top: 48px; padding-top: 16px; border-top: 1px solid GrayText; font-size: 15.5px; }
.margin-notes h2 { font-size: 15px; font-weight: 600; margin: 0 0 12px; }
.margin-notes li { margin-bottom: 18px; }
.margin-notes .quote { margin: 0 0 6px; font-size: 14px; }
.margin-notes .who { display: block; font-size: 12.5px; color: GrayText; }
.margin-notes .msg.ai { font-family: var(--font-voice); }
.margin-notes .msg p { margin: 0 0 6px; }
.margin-notes .back { text-decoration: none; }
.sketch svg { width: 100%; height: auto; max-height: 360px; }
.faint { color: GrayText; }
footer { margin-top: 48px; font-size: 12.5px; color: GrayText; }
@media print {
  html, body { background: white; color: black; }
  body { max-width: none; padding: 0; font-size: 11.5pt; }
  .note-title { font-size: 24pt; }
  pre, table, figure, blockquote, img, .margin-notes li { break-inside: avoid; }
  h1, h2, h3 { break-after: avoid; }
  a { text-decoration: none; }
  footer { display: none; }
  @page { margin: 2cm 2.2cm; }
}
`;

/** CSP for the exported file: no scripts, no network except images. */
export const EXPORT_CSP = "default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export function docToStandaloneHtml(doc: DocNode, o: HtmlOptions): string {
  const title = escapeHtml(o.title.trim() || 'Untitled');
  const when = o.exportedAt !== undefined ? new Date(o.exportedAt).toISOString().slice(0, 10) : '';
  const lang = /^[a-zA-Z-]{2,15}$/.test(o.lang ?? '') ? o.lang! : 'en';
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
<article>
${docToHtmlFragment(doc, o)}
</article>
<footer>Exported from ${escapeHtml(APP_NAME)}${when ? ` on ${when}` : ''}.</footer>
</body>
</html>
`;
}
