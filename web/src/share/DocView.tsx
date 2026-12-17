// OWNER: S16 share-export. Read-only rendering of a note document with React elements
// (never innerHTML for note text). Margin notes are highlighted in the text and listed next
// to the top-level block they belong to. Used by the public share page.
import { Fragment, type ReactNode } from 'react';
import katex from 'katex';
import DOMPurify from 'dompurify';
import {
  inlineText, safeHref, safeImageSrc, segmentInline, type Anchor, type Anchoring, type DocMark, type DocNode,
} from './docModel';

export interface DocViewProps {
  doc: DocNode;
  anchoring?: Anchoring | null;
  /** Rewrites our own image URLs (the public page adds ?share=<token>). */
  imageSrc?: (src: string) => string;
  /** Renders the notes that belong to one top-level block. */
  renderNotes?: (anchors: Anchor[]) => ReactNode;
  activeNote?: number | null;
  onAnchorClick?: (n: number) => void;
}

/** KaTeX MathML, sanitised again in the browser. Plain TeX when that isn't possible. */
function MathView({ latex, display }: { latex: string; display: boolean }) {
  let html: string | null = null;
  try {
    const raw = katex.renderToString(latex, { output: 'mathml', throwOnError: false, displayMode: display, trust: false, strict: 'ignore' });
    if (DOMPurify.isSupported) html = DOMPurify.sanitize(raw, { USE_PROFILES: { mathMl: true } });
  } catch { html = null; }
  const Tag = display ? 'div' : 'span';
  if (html === null) return <code className={display ? 'shr-math-block' : 'shr-math'}>{latex}</code>;
  return <Tag className={display ? 'shr-math-block' : 'shr-math'} dangerouslySetInnerHTML={{ __html: html }} />;
}

function withMarks(content: ReactNode, marks: DocMark[]): ReactNode {
  let el = content;
  for (const m of marks) {
    switch (m.type) {
      case 'bold': el = <strong>{el}</strong>; break;
      case 'italic': el = <em>{el}</em>; break;
      case 'underline': el = <u>{el}</u>; break;
      case 'strike': el = <s>{el}</s>; break;
      case 'code': el = <code>{el}</code>; break;
      case 'highlight': el = <mark className="shr-hl">{el}</mark>; break;
      default: break;
    }
  }
  const link = marks.find((m) => m.type === 'link');
  const href = link ? safeHref(link.attrs?.href) : null;
  if (href) el = <a href={href} target="_blank" rel="noopener noreferrer nofollow">{el}</a>;
  return el;
}

function Leaf({ node, p }: { node: DocNode; p: DocViewProps }) {
  switch (node.type) {
    case 'hardBreak': return <br />;
    case 'inlineMath': return <MathView latex={String(node.attrs?.latex ?? '')} display={false} />;
    case 'image': {
      const src = safeImageSrc(node.attrs?.src, p.imageSrc);
      const alt = String(node.attrs?.alt ?? '');
      return src ? <img className="shr-img" src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" /> : <>{alt}</>;
    }
    default: return <>{inlineText(node)}</>;
  }
}

function Inline({ block, p }: { block: DocNode; p: DocViewProps }) {
  const anchors = p.anchoring?.byBlock.get(block) ?? [];
  const segs = segmentInline(block, anchors);
  return (
    <>
      {segs.map((s, i) => {
        if (s.kind === 'end') {
          return (
            <sup key={i} className="shr-ref">
              <a href={`#note-${s.anchor.n}`} id={`ref-${s.anchor.n}`} aria-label={`Margin note ${s.anchor.n}`}
                onClick={() => p.onAnchorClick?.(s.anchor.n)}>{s.anchor.n}</a>
            </sup>
          );
        }
        const piece = s.kind === 'leaf' ? <Leaf node={s.node} p={p} /> : withMarks(s.text, s.marks);
        if (!s.anchors.length) return <Fragment key={i}>{piece}</Fragment>;
        const active = s.anchors.some((a) => a.n === p.activeNote);
        return (
          <mark key={i} className={`shr-anchor${active ? ' is-active' : ''}`} data-note={s.anchors.map((a) => a.n).join(' ')}
            onClick={() => p.onAnchorClick?.(s.anchors[0].n)}>{piece}</mark>
        );
      })}
    </>
  );
}

function Children({ nodes, p }: { nodes?: DocNode[]; p: DocViewProps }) {
  return <>{(nodes ?? []).map((n, i) => <Node key={i} node={n} p={p} />)}</>;
}

function Node({ node: n, p }: { node: DocNode; p: DocViewProps }): ReactNode {
  switch (n.type) {
    case 'paragraph': return <p><Inline block={n} p={p} /></p>;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1) || 1));
      const H = `h${level}` as 'h1';
      return <H><Inline block={n} p={p} /></H>;
    }
    case 'blockquote': return <blockquote><Children nodes={n.content} p={p} /></blockquote>;
    case 'bulletList': return <ul><Children nodes={n.content} p={p} /></ul>;
    case 'orderedList': {
      const start = Number(n.attrs?.start ?? 1);
      return <ol start={Number.isInteger(start) ? start : 1}><Children nodes={n.content} p={p} /></ol>;
    }
    case 'listItem': return <li><Children nodes={n.content} p={p} /></li>;
    case 'taskList': return <ul className="shr-tasks"><Children nodes={n.content} p={p} /></ul>;
    case 'taskItem': {
      const checked = Boolean(n.attrs?.checked);
      return (
        <li className="shr-task" data-checked={checked}>
          <input type="checkbox" checked={checked} disabled readOnly aria-label={checked ? 'Done' : 'Not done'} />
          <div><Children nodes={n.content} p={p} /></div>
        </li>
      );
    }
    case 'codeBlock': {
      const lang = String(n.attrs?.language ?? '').replace(/[^\w+#.-]/g, '');
      const anchors = p.anchoring?.byBlock.get(n) ?? [];
      return (
        <>
          <pre className="shr-code" data-language={lang || undefined}>
            <code>{(n.content ?? []).map(inlineText).join('')}</code>
          </pre>
          {anchors.map((a) => (
            <sup key={a.n} className="shr-ref"><a href={`#note-${a.n}`} id={`ref-${a.n}`} onClick={() => p.onAnchorClick?.(a.n)}>{a.n}</a></sup>
          ))}
        </>
      );
    }
    case 'blockMath': return <MathView latex={String(n.attrs?.latex ?? '')} display />;
    case 'horizontalRule': return <hr />;
    case 'image': return <p><Leaf node={n} p={p} /></p>;
    case 'table':
      return (
        <div className="shr-table-wrap">
          <table><tbody><Children nodes={n.content} p={p} /></tbody></table>
        </div>
      );
    case 'tableRow': return <tr><Children nodes={n.content} p={p} /></tr>;
    case 'tableHeader':
    case 'tableCell': {
      const Cell = n.type === 'tableHeader' ? 'th' : 'td';
      const cs = Number(n.attrs?.colspan ?? 1);
      const rs = Number(n.attrs?.rowspan ?? 1);
      return (
        <Cell colSpan={Number.isInteger(cs) && cs > 1 ? cs : undefined} rowSpan={Number.isInteger(rs) && rs > 1 ? rs : undefined}>
          <Children nodes={n.content} p={p} />
        </Cell>
      );
    }
    case 'text': return withMarks(n.text ?? '', n.marks ?? []);
    default:
      if (n.content) return <Children nodes={n.content} p={p} />;
      return null;
  }
}

/** Anchors of every textblock inside a top-level block, in reading order. */
function anchorsWithin(n: DocNode, anchoring: Anchoring | null | undefined): Anchor[] {
  if (!anchoring) return [];
  const out: Anchor[] = [];
  const walk = (x: DocNode) => {
    const list = anchoring.byBlock.get(x);
    if (list) out.push(...list);
    (x.content ?? []).forEach(walk);
  };
  walk(n);
  return out.sort((a, b) => a.n - b.n);
}

export function DocView(props: DocViewProps) {
  const blocks = props.doc.content ?? [];
  return (
    <div className="shr-doc">
      {blocks.map((n, i) => {
        const anchors = anchorsWithin(n, props.anchoring);
        return (
          <div key={i} className={`shr-row${anchors.length ? ' has-notes' : ''}`}>
            <div className="shr-block"><Node node={n} p={props} /></div>
            {anchors.length > 0 && props.renderNotes ? <aside className="shr-side">{props.renderNotes(anchors)}</aside> : null}
          </div>
        );
      })}
    </div>
  );
}
