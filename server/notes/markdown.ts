// OWNER: S03 notes-sync. Markdown -> Tiptap-shaped Yjs document (no ProseMirror on the server).
// Node names and attributes match what @tiptap/y-tiptap writes for the editor's schema:
//   paragraph, heading{level}, bulletList, orderedList{start}, listItem, taskList, taskItem{checked},
//   blockquote, codeBlock{language}, table, tableRow, tableHeader, tableCell, horizontalRule,
//   blockMath{latex}, inlineMath{latex}, hardBreak.
// Marks become XmlText formatting attributes: bold, italic, strike, code, link{href}.
// Every textblock gets a fresh blockId.
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { BLOCK_ID_ATTR, TEXTBLOCK_TYPES, Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import { safeUrl } from '../../shared/url';

// ---------- intermediate tree ----------

export type Marks = Record<string, Record<string, unknown>>;
export type Inline =
  | { kind: 'text'; text: string; marks: Marks }
  | { kind: 'leaf'; type: string; attrs: Record<string, unknown> };

export interface MdBlock {
  type: string;
  attrs?: Record<string, unknown>;
  /** Children for container nodes. */
  content?: MdBlock[];
  /** Inline content for textblocks. */
  inline?: Inline[];
}

const TEXTBLOCKS = new Set<string>(TEXTBLOCK_TYPES);

// ---------- inline ----------

const isWordChar = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}]/u.test(c);

function findClosing(s: string, delim: string, from: number): number {
  let i = from;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s.startsWith(delim, i)) return i;
    i += 1;
  }
  return -1;
}

/** Find the `]` matching an opening `[` at `open` (nesting aware, skips escapes). */
function findBracket(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i += 1; continue; }
    if (c === '[') depth += 1;
    else if (c === ']') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function pushText(out: Inline[], text: string, marks: Marks): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === 'text' && sameMarks(last.marks, marks)) last.text += text;
  else out.push({ kind: 'text', text, marks });
}

function sameMarks(a: Marks, b: Marks): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in b && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** The URL of a Markdown link target (`<url>` or `url "title"`), when it may be opened. */
const safeHref = (url: string): string | null => safeUrl(url.trim().replace(/^<|>$/g, '').split(/\s+/)[0] ?? '');

/** Parse one line-run of inline Markdown into text runs and leaf nodes. */
export function parseInline(s: string, marks: Marks = {}): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => { pushText(out, buf, marks); buf = ''; };
  const inCode = 'code' in marks;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    // escapes
    if (c === '\\' && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if (inCode) { buf += c; i += 1; continue; }
    // code span
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n += 1;
      const ticks = '`'.repeat(n);
      const end = s.indexOf(ticks, i + n);
      if (end !== -1) {
        let code = s.slice(i + n, end);
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ')) code = code.slice(1, -1);
        flush();
        pushText(out, code, { ...marks, code: {} });
        i = end + n;
        continue;
      }
      buf += ticks; i += n; continue;
    }
    // inline math $…$ (not $$, not "$5 and $10")
    if (c === '$' && s[i + 1] !== '$' && s[i + 1] && s[i + 1] !== ' ') {
      let j = i + 1;
      let end = -1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === '$') { end = j; break; }
        j += 1;
      }
      if (end > i + 1 && s[end - 1] !== ' ' && !/\d/.test(s[end + 1] ?? '')) {
        flush();
        out.push({ kind: 'leaf', type: 'inlineMath', attrs: { latex: s.slice(i + 1, end) } });
        i = end + 1;
        continue;
      }
    }
    // autolink <https://…>
    if (c === '<') {
      const m = /^<((?:https?|mailto):[^\s<>]+)>/i.exec(s.slice(i));
      if (m) {
        flush();
        pushText(out, m[1], { ...marks, link: { href: m[1] } });
        i += m[0].length;
        continue;
      }
    }
    // image ![alt](src) -> alt text linked to the source (images are uploaded assets in the editor)
    // link [text](href)
    if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const open = c === '!' ? i + 1 : i;
      const close = findBracket(s, open);
      if (close !== -1 && s[close + 1] === '(') {
        const endParen = s.indexOf(')', close + 2);
        if (endParen !== -1) {
          const label = s.slice(open + 1, close);
          const href = safeHref(s.slice(close + 2, endParen));
          flush();
          const inner = href ? { ...marks, link: { href } } : marks;
          for (const part of parseInline(label || href || '', inner)) {
            if (part.kind === 'text') pushText(out, part.text, part.marks);
            else out.push(part);
          }
          i = endParen + 1;
          continue;
        }
      }
    }
    // strong / strike / emphasis
    const pairs: [string, string][] = [['**', 'bold'], ['__', 'bold'], ['~~', 'strike'], ['*', 'italic'], ['_', 'italic']];
    let matched = false;
    for (const [d, mark] of pairs) {
      if (!s.startsWith(d, i)) continue;
      if (s[i + d.length] === ' ' || s[i + d.length] === undefined) continue;
      if (d[0] === '_' && isWordChar(s[i - 1])) continue; // snake_case
      const end = findClosing(s, d, i + d.length);
      if (end === -1 || end === i + d.length) continue;
      if (s[end - 1] === ' ') continue;
      if (d[0] === '_' && isWordChar(s[end + d.length])) continue;
      if (d === '*' && s[end + 1] === '*') continue; // let ** pair up first
      flush();
      for (const part of parseInline(s.slice(i + d.length, end), { ...marks, [mark]: {} })) {
        if (part.kind === 'text') pushText(out, part.text, part.marks);
        else out.push(part);
      }
      i = end + d.length;
      matched = true;
      break;
    }
    if (matched) continue;
    buf += c;
    i += 1;
  }
  flush();
  return out;
}

/** Paragraph lines -> inline content. Soft breaks become spaces, hard breaks become hardBreak. */
function inlineFromLines(lines: string[]): Inline[] {
  const out: Inline[] = [];
  lines.forEach((raw, idx) => {
    const last = idx === lines.length - 1;
    let line = raw.replace(/^\s+/, '');
    let hard = false;
    if (!last && (/ {2,}$/.test(line) || /(^|[^\\])\\$/.test(line))) {
      hard = true;
      line = line.replace(/ {2,}$/, '').replace(/\\$/, '');
    } else {
      line = line.replace(/\s+$/, '');
    }
    for (const part of parseInline(line)) {
      if (part.kind === 'text') pushText(out, part.text, part.marks);
      else out.push(part);
    }
    if (!last) {
      if (hard) out.push({ kind: 'leaf', type: 'hardBreak', attrs: {} });
      else pushText(out, ' ', {});
    }
  });
  return out;
}

// ---------- blocks ----------

const RE = {
  fence: /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)?.*$/,
  heading: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  quote: /^ {0,3}>/,
  list: /^(\s*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/,
  tableSep: /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/,
  mathOpen: /^\s*\$\$/,
};

const indentOf = (line: string): number => (/^\s*/.exec(line)?.[0].length ?? 0);
const detab = (line: string): string => line.replace(/\t/g, '    ');

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i += 1; continue; }
    if (c === '`') inCode = !inCode;
    if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  return lines[i].includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-');
}

function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i];
  return RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) || RE.list.test(l)
    || RE.mathOpen.test(l) || isTableStart(lines, i);
}

const para = (inline: Inline[]): MdBlock => ({ type: 'paragraph', inline });

export function parseBlocks(input: string[]): MdBlock[] {
  const lines = input.map(detab);
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    // fenced code
    const fence = RE.fence.exec(line);
    if (fence) {
      const indent = fence[1].length;
      const marker = fence[2];
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const l = lines[i];
        const t = l.trim();
        if (t.startsWith(marker[0].repeat(marker.length)) && /^[`~]+$/.test(t) && t[0] === marker[0]) { i += 1; break; }
        body.push(l.slice(Math.min(indent, indentOf(l))));
        i += 1;
      }
      const lang = (fence[3] ?? '').trim();
      const text = body.join('\n');
      out.push({ type: 'codeBlock', attrs: { language: lang || null }, inline: text ? [{ kind: 'text', text, marks: {} }] : [] });
      continue;
    }

    // block math $$ … $$
    if (RE.mathOpen.test(line)) {
      const first = line.trim().slice(2);
      if (first.endsWith('$$') && first.length >= 2) {
        out.push({ type: 'blockMath', attrs: { latex: first.slice(0, -2).trim() } });
        i += 1;
        continue;
      }
      const body: string[] = first.trim() ? [first] : [];
      i += 1;
      let closed = false;
      while (i < lines.length) {
        const t = lines[i].trim();
        if (t.endsWith('$$')) {
          const rest = t.slice(0, -2);
          if (rest.trim()) body.push(rest);
          i += 1;
          closed = true;
          break;
        }
        body.push(lines[i]);
        i += 1;
      }
      if (closed) { out.push({ type: 'blockMath', attrs: { latex: body.join('\n').trim() } }); continue; }
      // unclosed: keep it as plain text, never lose the writer's words
      out.push(para(inlineFromLines([`$$${first}`, ...body])));
      continue;
    }

    // heading
    const h = RE.heading.exec(line);
    if (h) {
      out.push({ type: 'heading', attrs: { level: h[1].length }, inline: parseInline((h[2] ?? '').trim()) });
      i += 1;
      continue;
    }

    // horizontal rule (before lists: "- - -" / "***")
    if (RE.hr.test(line)) { out.push({ type: 'horizontalRule' }); i += 1; continue; }

    // blockquote
    if (RE.quote.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        if (RE.quote.test(lines[i])) body.push(lines[i].replace(/^ {0,3}> ?/, ''));
        else if (body.length && !startsBlock(lines, i)) body.push(lines[i]); // lazy continuation
        else break;
        i += 1;
      }
      const content = parseBlocks(body);
      out.push({ type: 'blockquote', content: content.length ? content : [para([])] });
      continue;
    }

    // table
    if (isTableStart(lines, i)) {
      const header = splitRow(lines[i]);
      const cols = header.length;
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const cell = (type: string, text: string): MdBlock => ({ type, content: [para(parseInline(text))] });
      const pad = (r: string[]) => Array.from({ length: cols }, (_, k) => r[k] ?? '');
      out.push({
        type: 'table',
        content: [
          { type: 'tableRow', content: header.map((t) => cell('tableHeader', t)) },
          ...rows.map((r) => ({ type: 'tableRow', content: pad(r).map((t) => cell('tableCell', t)) })),
        ],
      });
      continue;
    }

    // lists
    if (RE.list.test(line)) {
      const [block, next] = parseList(lines, i);
      out.push(...block);
      i = next;
      continue;
    }

    // paragraph
    const body: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) { body.push(lines[i]); i += 1; }
    out.push(para(inlineFromLines(body)));
  }
  return out;
}

type ListKind = 'bulletList' | 'orderedList' | 'taskList';

function parseList(lines: string[], start: number): [MdBlock[], number] {
  const lists: MdBlock[] = [];
  const base = indentOf(lines[start]);
  let i = start;
  let current: MdBlock | null = null;
  let currentKind: ListKind | null = null;

  while (i < lines.length) {
    const m = RE.list.exec(lines[i]);
    if (!m || m[1].length !== base) break;
    if (RE.hr.test(lines[i])) break;
    const marker = m[2];
    const ordered = /\d/.test(marker);
    let first = m[3] ?? '';
    const task = !ordered ? /^\[([ xX])\](?:\s+|$)(.*)$/.exec(first) : null;
    const kind: ListKind = ordered ? 'orderedList' : task ? 'taskList' : 'bulletList';
    if (task) first = task[2];
    const contentIndent = base + marker.length + 1;

    // gather this item's lines
    const itemLines: string[] = [first];
    i += 1;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) {
        // a blank line continues the item only if the next text is indented under it
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j += 1;
        if (j < lines.length && indentOf(lines[j]) >= contentIndent) {
          for (; i < j; i++) itemLines.push('');
          continue;
        }
        break;
      }
      if (indentOf(l) >= contentIndent || (indentOf(l) > base && RE.list.test(l))) {
        itemLines.push(l.slice(Math.min(contentIndent, indentOf(l))));
        i += 1;
        continue;
      }
      // lazy paragraph continuation
      if (!startsBlock(lines, i) && itemLines[itemLines.length - 1].trim()) { itemLines.push(l.trim()); i += 1; continue; }
      break;
    }

    let content = parseBlocks(itemLines);
    if (!content.length || content[0].type !== 'paragraph') content = [para([]), ...content];
    const item: MdBlock = task
      ? { type: 'taskItem', attrs: { checked: task[1].toLowerCase() === 'x' }, content }
      : { type: 'listItem', content };

    if (!current || currentKind !== kind) {
      current = { type: kind, content: [] };
      if (kind === 'orderedList') {
        const n = parseInt(marker, 10);
        current.attrs = { start: Number.isFinite(n) ? n : 1 };
      }
      currentKind = kind;
      lists.push(current);
    }
    current.content!.push(item);

    // skip blank lines between items of the same list
    let j = i;
    while (j < lines.length && !lines[j].trim()) j += 1;
    if (j < lines.length && j !== i) {
      const nm = RE.list.exec(lines[j]);
      if (nm && nm[1].length === base) { i = j; continue; }
      break;
    }
  }
  return [lists, i];
}

export function parseMarkdown(markdown: string): MdBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  return parseBlocks(lines);
}

// ---------- Yjs ----------

function writeInline(el: Y.XmlElement, inline: Inline[]): void {
  let text: Y.XmlText | null = null;
  for (const part of inline) {
    if (part.kind === 'text') {
      if (!text) {
        text = new Y.XmlText();
        el.insert(el.length, [text]);
      }
      text.insert(text.length, part.text, { ...part.marks });
    } else {
      text = null;
      const leaf = new Y.XmlElement(part.type);
      el.insert(el.length, [leaf]);
      for (const [k, v] of Object.entries(part.attrs)) if (v !== null && v !== undefined) leaf.setAttribute(k, v as never);
    }
  }
}

function writeBlock(parent: Y.XmlFragment | Y.XmlElement, b: MdBlock, newBlockId: () => string): void {
  const el = new Y.XmlElement(b.type);
  parent.insert(parent.length, [el]);
  for (const [k, v] of Object.entries(b.attrs ?? {})) if (v !== null && v !== undefined) el.setAttribute(k, v as never);
  if (TEXTBLOCKS.has(b.type)) {
    el.setAttribute(BLOCK_ID_ATTR, newBlockId());
    writeInline(el, b.inline ?? []);
    return;
  }
  for (const child of b.content ?? []) writeBlock(el, child, newBlockId);
}

/** Write a title and Markdown body into an (empty) doc. */
export function writeMarkdown(doc: Y.Doc, title: string, markdown: string, newBlockId: () => string = randomUUID): void {
  const blocks = parseMarkdown(markdown);
  if (!blocks.length) blocks.push(para([]));
  doc.transact(() => {
    if (title) doc.getText(Y_TITLE_FIELD).insert(0, title);
    const frag = doc.getXmlFragment(Y_BODY_FIELD);
    for (const b of blocks) writeBlock(frag, b, newBlockId);
  });
}

/** Plain text (blocks separated by blank lines) -> paragraphs, no Markdown interpretation. */
export function writePlainText(doc: Y.Doc, title: string, text: string, newBlockId: () => string = randomUUID): void {
  const paras = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).filter((p, i, all) => p.length > 0 || all.length === 1);
  const blocks: MdBlock[] = (paras.length ? paras : ['']).map((p) => {
    const inline: Inline[] = [];
    p.split('\n').forEach((line, i) => {
      if (i > 0) inline.push({ kind: 'leaf', type: 'hardBreak', attrs: {} });
      if (line) inline.push({ kind: 'text', text: line, marks: {} });
    });
    return para(inline);
  });
  doc.transact(() => {
    if (title) doc.getText(Y_TITLE_FIELD).insert(0, title);
    const frag = doc.getXmlFragment(Y_BODY_FIELD);
    for (const b of blocks) writeBlock(frag, b, newBlockId);
  });
}
