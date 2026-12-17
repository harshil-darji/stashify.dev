// OWNER: S16 share-export. Note -> GitHub-flavoured Markdown. Margin notes become footnotes
// placed right after the sentence they are about.
import { AI_CALL_NAME } from '../../../shared/brand';
import type { Thought } from '../../../shared/types';
import {
  anchorThoughts, exportableThoughts, inlineText, safeHref, safeImageSrc, segmentInline,
  type Anchor, type Anchoring, type DocMark, type DocNode, type Segment,
} from './docModel';

export interface MarkdownOptions {
  title: string;
  /** Margin notes to add as footnotes (open and resolved only). Omit for "just my words". */
  thoughts?: Thought[] | null;
  /** Rewrite our own image URLs (e.g. to absolute ones). */
  imageSrc?: (src: string) => string;
  /** Label for the writer's own replies in footnotes. */
  meLabel?: string;
}

interface Ctx {
  anchoring: Anchoring | null;
  imageSrc?: (src: string) => string;
  inTable: boolean;
}

const BACKTICKS = /`+/g;

/** Escape characters that would otherwise turn plain text into Markdown syntax. */
export function escapeMarkdownText(s: string, inTable = false): string {
  let out = s.replace(/[\\`*_[\]<>~$]/g, (c) => `\\${c}`);
  if (inTable) out = out.replace(/\|/g, '\\|');
  return out;
}

/** Escape things that only matter at the start of a line (headings, lists, quotes, rules). */
function escapeLineStarts(s: string): string {
  return s
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)([#>+-])/, '$1\\$2')
        .replace(/^(\s*)(\d+)([.)])/, '$1$2\\$3')
        .replace(/^(\s*)=(=+\s*)$/, '$1\\=$2'),
    )
    .join('\n');
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(BACKTICKS) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function wrapMarks(inner: string, marks: DocMark[], raw: string): string {
  if (!inner) return inner;
  const types = new Set(marks.map((m) => m.type));
  if (types.has('code')) {
    let s = codeSpan(raw);
    const link = marks.find((m) => m.type === 'link');
    const href = link ? safeHref(link.attrs?.href) : null;
    if (href) s = `[${s}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
    return s;
  }
  // Keep surrounding whitespace outside the delimiters, or the emphasis won't parse.
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  let core = m[2];
  if (!core) return inner;
  if (types.has('bold')) core = `**${core}**`;
  if (types.has('italic')) core = `_${core}_`;
  if (types.has('strike')) core = `~~${core}~~`;
  const link = marks.find((mk) => mk.type === 'link');
  const href = link ? safeHref(link.attrs?.href) : null;
  if (href) core = `[${core}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
  return `${m[1]}${core}${m[3]}`;
}

function inlineLeaf(n: DocNode, c: Ctx): string {
  switch (n.type) {
    case 'hardBreak':
      return c.inTable ? '<br>' : '\\\n';
    case 'inlineMath':
      return `$${String(n.attrs?.latex ?? '')}$`;
    case 'image': {
      const src = safeImageSrc(n.attrs?.src, c.imageSrc);
      const alt = escapeMarkdownText(String(n.attrs?.alt ?? ''), c.inTable);
      return src ? `![${alt}](${src.replace(/[()\s]/g, encodeURIComponent)})` : alt;
    }
    default:
      return escapeMarkdownText(inlineText(n), c.inTable);
  }
}

function inlineMarkdown(block: DocNode, c: Ctx): string {
  const anchors: Anchor[] = c.anchoring?.byBlock.get(block) ?? [];
  const segs: Segment[] = segmentInline(block, anchors);
  let out = '';
  for (const s of segs) {
    if (s.kind === 'end') out += `[^${s.anchor.n}]`;
    else if (s.kind === 'leaf') out += inlineLeaf(s.node, c);
    else out += wrapMarks(escapeMarkdownText(s.text, c.inTable), s.marks, s.text);
  }
  return c.inTable ? out : escapeLineStarts(out);
}

const indent = (s: string, pad: string, firstPad = pad) =>
  s.split('\n').map((l, i) => (l === '' ? '' : (i === 0 ? firstPad : pad) + l)).join('\n');

function blocks(nodes: DocNode[] | undefined, c: Ctx, tight = false): string {
  return (nodes ?? []).map((n) => block(n, c)).filter((s) => s !== '').join(tight ? '\n' : '\n\n');
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

function listItems(n: DocNode, c: Ctx): string {
  const ordered = n.type === 'orderedList';
  let num = Number(n.attrs?.start ?? 1) || 1;
  return (n.content ?? [])
    .map((item) => {
      let marker = ordered ? `${num++}. ` : '- ';
      if (item.type === 'taskItem') marker += item.attrs?.checked ? '[x] ' : '[ ] ';
      // Tight item: one paragraph, then nested lists directly under it.
      const kids = item.content ?? [];
      const tight = kids.slice(1).every((k) => LIST_TYPES.has(k.type));
      const body = blocks(kids, c, tight) || '';
      return indent(body, ' '.repeat(ordered ? marker.replace(/\[.\] $/, '').length : 2), marker);
    })
    .join('\n');
}

function tableCell(cell: DocNode, c: Ctx): string {
  const inner: Ctx = { ...c, inTable: true };
  const parts = (cell.content ?? []).map((p) => (p.content ? inlineMarkdown(p, inner) : ''));
  return parts.join('<br>').replace(/\n/g, ' ').trim() || ' ';
}

function table(n: DocNode, c: Ctx): string {
  const rows = (n.content ?? []).map((r) => (r.content ?? []).map((cell) => tableCell(cell, c)));
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill(' ')];
  const line = (r: string[]) => `| ${pad(r).join(' | ')} |`;
  const out = [line(rows[0]), `|${Array(width).fill(' --- ').join('|')}|`, ...rows.slice(1).map(line)];
  return out.join('\n');
}

function block(n: DocNode, c: Ctx): string {
  switch (n.type) {
    case 'paragraph':
      return inlineMarkdown(n, c);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1) || 1));
      return `${'#'.repeat(level)} ${inlineMarkdown(n, c).replace(/\\\n/g, ' ')}`;
    }
    case 'blockquote':
      return blocks(n.content, c).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listItems(n, c);
    case 'codeBlock': {
      const text = (n.content ?? []).map(inlineText).join('');
      const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
      const fence = '`'.repeat(longest + 1);
      const lang = String(n.attrs?.language ?? '').replace(/[^\w+#.-]/g, '');
      const anchors = c.anchoring?.byBlock.get(n) ?? [];
      const refs = anchors.map((a) => `[^${a.n}]`).join('');
      return `${fence}${lang}\n${text}\n${fence}${refs ? `\n${refs}` : ''}`;
    }
    case 'blockMath':
      return `$$\n${String(n.attrs?.latex ?? '')}\n$$`;
    case 'horizontalRule':
      return '---';
    case 'table':
      return table(n, c);
    case 'image':
      return inlineLeaf(n, c);
    case 'hardBreak':
      return '';
    default:
      if (n.content) return blocks(n.content, c);
      return escapeMarkdownText(inlineText(n));
  }
}

function footnoteBody(t: Thought, me: string): string {
  const lines: string[] = [];
  for (const m of t.messages) {
    const who = m.author === 'ai' ? AI_CALL_NAME : me;
    let text = m.text.trim();
    if (m.svg) text = text ? `${text} (with a sketch)` : '(a sketch)';
    if (!text) continue;
    const sources = m.sources.filter((s) => /^https?:\/\//i.test(s.url));
    lines.push(`**${who}:** ${text.replace(/\n{2,}/g, '\n')}`);
    if (sources.length) lines.push(`Sources: ${sources.map((s) => `[${s.n}] <${s.url.replace(/[<>\s]/g, encodeURIComponent)}>`).join(', ')}`);
  }
  if (t.status === 'resolved') lines.push('_(resolved)_');
  return lines.join('\n\n') || '_(empty note)_';
}

/** The whole note as Markdown. Title first, body, then footnotes when notes are included. */
export function docToMarkdown(doc: DocNode, o: MarkdownOptions): string {
  const thoughts = o.thoughts ? exportableThoughts(o.thoughts) : null;
  const anchoring = thoughts && thoughts.length ? anchorThoughts(doc, thoughts) : null;
  const c: Ctx = { anchoring, imageSrc: o.imageSrc, inTable: false };
  const parts: string[] = [];
  const title = o.title.trim();
  if (title) parts.push(`# ${escapeMarkdownText(title)}`);
  const body = blocks(doc.content, c).replace(/\n{3,}/g, '\n\n').trim();
  if (body) parts.push(body);
  if (anchoring) {
    const me = o.meLabel ?? 'Me';
    const notes = anchoring.ordered.map((a) => `[^${a.n}]: ${indent(footnoteBody(a.thought, me), '    ', '')}`);
    if (notes.length) parts.push(notes.join('\n\n'));
    if (anchoring.unanchored.length) {
      const rest = anchoring.unanchored.map((t) => `- On "${escapeMarkdownText(t.quote)}": ${footnoteBody(t, me).replace(/\n+/g, ' ')}`);
      parts.push(`---\n\nNotes on text that has since changed:\n\n${rest.join('\n')}`);
    }
  }
  return `${parts.join('\n\n')}\n`;
}
