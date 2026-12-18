// OWNER: S09 threads-ui. A tiny, safe Markdown subset for AI text.
// Parses into a plain AST and renders with React elements only: no innerHTML, no raw HTML.
// Anything that looks like HTML is shown as literal text. Links are http(s) only.
//
// Blocks: paragraphs, "- " / "* " / "1. " lists, "> " quotes, ``` fences, "#" headings
// (rendered as a strong line: margin notes have no room for real headings).
// Inline: **strong**, *em* / _em_, `code`, [text](url), bare http(s) URLs, [n] citations,
// backslash escapes, single newlines as line breaks.
import { Fragment, type ReactNode } from 'react';
import type { Source } from '../../../shared/types';
import { safeUrl, urlHost } from '../../../shared/url';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'cite'; n: number }
  | { t: 'br' };

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; c: Inline[] }
  | { t: 'quote'; c: Inline[] }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'ol'; start: number; items: Inline[][] }
  | { t: 'pre'; v: string; lang: string };

const MAX_DEPTH = 4;

/** A link target that may be opened (http, https or mailto; see shared/url.ts), or null. */
export function safeHref(raw: string | null | undefined): string | null {
  return safeUrl(raw);
}

// ---------- block parsing ----------

const UL_RE = /^\s{0,3}[-*+]\s+(.*)$/;
const OL_RE = /^\s{0,3}(\d{1,6})[.)]\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const HEAD_RE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$/;

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push({ t: 'p', c: parseInline(para.join('\n')) });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE_RE.exec(line);
    if (fence) {
      flushPara();
      const marker = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) body.push(lines[i++]);
      i++; // skip closing fence (or run off the end while streaming)
      out.push({ t: 'pre', v: body.join('\n'), lang: fence[2] || '' });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      i++;
      continue;
    }
    const head = HEAD_RE.exec(line);
    if (head) {
      flushPara();
      out.push({ t: 'h', c: parseInline(head[1]) });
      i++;
      continue;
    }
    if (QUOTE_RE.test(line)) {
      flushPara();
      const body: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) body.push(QUOTE_RE.exec(lines[i++])![1]);
      out.push({ t: 'quote', c: parseInline(body.join('\n').trim()) });
      continue;
    }
    if (UL_RE.test(line) || OL_RE.test(line)) {
      flushPara();
      const ordered = !UL_RE.test(line);
      const re = ordered ? OL_RE : UL_RE;
      const items: string[] = [];
      const start = ordered ? Number(OL_RE.exec(line)![1]) : 1;
      while (i < lines.length) {
        const l = lines[i];
        const m = re.exec(l);
        if (m) {
          items.push(ordered ? m[2] : m[1]);
          i++;
        } else if (items.length && l.trim() && /^\s{2,}\S/.test(l)) {
          items[items.length - 1] += '\n' + l.trim(); // continuation line
          i++;
        } else break;
      }
      const parsed = items.map((it) => parseInline(it));
      out.push(ordered ? { t: 'ol', start, items: parsed } : { t: 'ul', items: parsed });
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return out;
}

// ---------- inline parsing ----------

const URL_RE = /^https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"*_]/i;
const CITE_RE = /^\[(\d{1,3})\](?!\()/;
const LINK_RE = /^\[([^\]\n]{1,300})\]\(\s*((?:[^\s()]|\([^\s()]*\))+)\s*\)/;

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const push = (n: Inline) => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
    out.push(n);
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);
    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#>!.\-+]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (depth < MAX_DEPTH && (rest.startsWith('**') || rest.startsWith('__'))) {
      const mark = rest.slice(0, 2);
      const end = src.indexOf(mark, i + 2);
      const intraword = mark === '__' && (/\w/.test(src[i - 1] ?? '') || /\w/.test(src[end + 2] ?? ''));
      if (end > i + 2 && !intraword && !/\s/.test(src[i + 2]) && !/\s/.test(src[end - 1])) {
        push({ t: 'strong', c: parseInline(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }
    if (depth < MAX_DEPTH && (ch === '*' || ch === '_')) {
      const prev = i > 0 ? src[i - 1] : ' ';
      const intraword = ch === '_' && /\w/.test(prev);
      if (!intraword && src[i + 1] && !/\s/.test(src[i + 1]) && src[i + 1] !== ch) {
        let end = i + 1;
        while ((end = src.indexOf(ch, end)) !== -1) {
          const after = src[end + 1] ?? ' ';
          if (!/\s/.test(src[end - 1]) && src[end + 1] !== ch && !(ch === '_' && /\w/.test(after))) break;
          end++;
        }
        if (end > i + 1) {
          push({ t: 'em', c: parseInline(src.slice(i + 1, end), depth + 1) });
          i = end + 1;
          continue;
        }
      }
    }
    if (ch === '[') {
      const cite = CITE_RE.exec(rest);
      if (cite) {
        push({ t: 'cite', n: Number(cite[1]) });
        i += cite[0].length;
        continue;
      }
      const link = LINK_RE.exec(rest);
      if (link) {
        const href = safeHref(link[2]);
        const label = depth < MAX_DEPTH ? parseInline(link[1], depth + 1) : [{ t: 'text' as const, v: link[1] }];
        if (href) push({ t: 'link', href, c: label });
        else {
          // Unsafe or relative target: keep the words, drop the link.
          if (buf) out.push({ t: 'text', v: buf });
          buf = '';
          out.push(...label);
        }
        i += link[0].length;
        continue;
      }
    }
    if ((ch === 'h' || ch === 'H') && (i === 0 || /[\s(]/.test(src[i - 1]))) {
      const m = URL_RE.exec(rest);
      if (m) {
        const href = safeHref(m[0]);
        if (href) {
          push({ t: 'link', href, c: [{ t: 'text', v: m[0] }] });
          i += m[0].length;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  if (buf) out.push({ t: 'text', v: buf });
  return out;
}

// ---------- plain text (copy, read aloud) ----------

function inlinePlain(nodes: Inline[], cites: boolean): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.v;
        case 'br':
          return '\n';
        case 'cite':
          return cites ? `[${n.n}]` : '';
        default:
          return inlinePlain(n.c, cites);
      }
    })
    .join('');
}

/** Markdown-free text. `citations:false` drops the [n] markers (for speech). */
export function aiPlainText(text: string, opts: { citations?: boolean } = {}): string {
  const cites = opts.citations ?? true;
  return parseBlocks(text)
    .map((b) => {
      switch (b.t) {
        case 'pre':
          return b.v;
        case 'ul':
          return b.items.map((it) => `• ${inlinePlain(it, cites)}`).join('\n');
        case 'ol':
          return b.items.map((it, k) => `${b.start + k}. ${inlinePlain(it, cites)}`).join('\n');
        default:
          return inlinePlain(b.c, cites);
      }
    })
    .join('\n\n')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}

// ---------- rendering ----------

export type InkMode = 'none' | 'flow' | 'stagger';

interface RenderCtx {
  sources: Source[];
  ink: InkMode;
  word: number;
}

const STAGGER_MS = 22;
const STAGGER_CAP = 48;

function renderWords(text: string, ctx: RenderCtx, key: string): ReactNode {
  if (ctx.ink === 'none') return text;
  const parts = text.split(/(\s+)/);
  return parts.map((p, k) => {
    if (!p || /^\s+$/.test(p)) return p;
    const idx = ctx.word++;
    const delay = ctx.ink === 'stagger' ? Math.min(idx, STAGGER_CAP) * STAGGER_MS : 0;
    return (
      <span key={`${key}w${k}`} className="ai-w" style={delay ? { animationDelay: `${delay}ms` } : undefined}>
        {p}
      </span>
    );
  });
}

function renderInline(nodes: Inline[], ctx: RenderCtx, keyPrefix: string): ReactNode[] {
  return nodes.map((n, k) => {
    const key = `${keyPrefix}.${k}`;
    switch (n.t) {
      case 'text':
        return <Fragment key={key}>{renderWords(n.v, ctx, key)}</Fragment>;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code key={key} className="ai-code">
            {n.v}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInline(n.c, ctx, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(n.c, ctx, key)}</em>;
      case 'link':
        return (
          <a key={key} href={n.href} target="_blank" rel="noopener noreferrer" className="ai-link">
            {renderInline(n.c, ctx, key)}
          </a>
        );
      case 'cite': {
        const src = ctx.sources.find((s) => s.n === n.n);
        const href = safeHref(src?.url);
        if (!src || !href) return <Fragment key={key}>{`[${n.n}]`}</Fragment>;
        return (
          <sup key={key} className="ai-cite">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Source ${n.n}: ${src.title || hostOf(href)}`}
              title={src.title || hostOf(href)}
              data-cite={n.n}
            >
              {n.n}
            </a>
          </sup>
        );
      }
    }
  });
}

const BARE_URL_RE = /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"*_]/gi;

/**
 * The writer's own words (thread replies, chat questions) as plain text, with bare http(s) URLs
 * made into links. No Markdown: what they typed is shown as typed.
 */
export function linkifyPlain(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(BARE_URL_RE)) {
    const at = m.index ?? 0;
    if (at > 0 && !/[\s(]/.test(text[at - 1])) continue; // part of a longer word
    const href = safeHref(m[0]);
    if (!href) continue;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <a key={at} href={href} target="_blank" rel="noopener noreferrer" className="ai-link">
        {m[0]}
      </a>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function hostOf(url: string): string {
  return urlHost(url);
}

export function renderAiMarkdown(text: string, sources: Source[], ink: InkMode): ReactNode[] {
  const ctx: RenderCtx = { sources, ink, word: 0 };
  return parseBlocks(text).map((b, k) => {
    const key = `b${k}`;
    switch (b.t) {
      case 'p':
        return <p key={key}>{renderInline(b.c, ctx, key)}</p>;
      case 'h':
        return (
          <p key={key} className="ai-h">
            <strong>{renderInline(b.c, ctx, key)}</strong>
          </p>
        );
      case 'quote':
        return <blockquote key={key}>{renderInline(b.c, ctx, key)}</blockquote>;
      case 'pre':
        return (
          <pre key={key} className="ai-pre" data-lang={b.lang || undefined}>
            <code>{b.v}</code>
          </pre>
        );
      case 'ul':
        return (
          <ul key={key}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it, ctx, `${key}.${j}`)}</li>
            ))}
          </ul>
        );
      case 'ol':
        return (
          <ol key={key} start={b.start !== 1 ? b.start : undefined}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it, ctx, `${key}.${j}`)}</li>
            ))}
          </ol>
        );
    }
  });
}
