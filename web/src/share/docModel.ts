// OWNER: S16 share-export. A plain ProseMirror-JSON view of a note, shared by every export
// format and the public page. It can come from a live editor (editor.getJSON()) or straight
// from a Yjs state (the public page), so exports and shares render the same way.
import * as Y from 'yjs';
import { LEAF_TEXT, TEXTBLOCK_TYPES, Y_BODY_FIELD, Y_TITLE_FIELD, BLOCK_ID_ATTR } from '../../../shared/doc';
import { findQuote } from '../../../shared/anchor';
import type { Thought } from '../../../shared/types';

export interface DocMark { type: string; attrs?: Record<string, unknown> }
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: DocMark[];
}

/** y-prosemirror stores overlapping marks of one type as "name--hash". */
const markName = (key: string): string => {
  const i = key.indexOf('--');
  return i === -1 ? key : key.slice(0, i);
};

function serializeY(item: Y.XmlElement | Y.XmlText): DocNode[] {
  if (item instanceof Y.XmlText) {
    const out: DocNode[] = [];
    for (const d of item.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
      if (typeof d.insert !== 'string' || d.insert === '') continue;
      const node: DocNode = { type: 'text', text: d.insert };
      if (d.attributes) {
        node.marks = Object.entries(d.attributes).map(([k, v]) => {
          const m: DocMark = { type: markName(k) };
          if (v && typeof v === 'object' && Object.keys(v).length) m.attrs = v as Record<string, unknown>;
          return m;
        });
      }
      out.push(node);
    }
    return out;
  }
  const node: DocNode = { type: item.nodeName };
  const attrs = item.getAttributes() as Record<string, unknown>;
  if (Object.keys(attrs).length) node.attrs = attrs;
  const kids = item.toArray().flatMap((c) => (c instanceof Y.XmlElement || c instanceof Y.XmlText ? serializeY(c) : []));
  if (kids.length) node.content = kids;
  return [node];
}

/** Decode a base64 Yjs update (PublicShare.state) into a title and a doc. */
export function docFromYjsState(state: Uint8Array | string): { title: string; doc: DocNode } {
  const bytes = typeof state === 'string' ? base64ToBytes(state) : state;
  const ydoc = new Y.Doc();
  if (bytes.byteLength) Y.applyUpdate(ydoc, bytes);
  const items = ydoc.getXmlFragment(Y_BODY_FIELD).toArray();
  const content = items.flatMap((c) => (c instanceof Y.XmlElement || c instanceof Y.XmlText ? serializeY(c) : []));
  const title = ydoc.getText(Y_TITLE_FIELD).toString();
  ydoc.destroy();
  return { title, doc: { type: 'doc', content } };
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

// ---------- textblocks and quote anchoring ----------

export const isTextblock = (n: DocNode): boolean => (TEXTBLOCK_TYPES as readonly string[]).includes(n.type);

/** Plain text of an inline node, exactly as docBlocks() / the server derive it. */
export function inlineText(n: DocNode): string {
  if (n.type === 'text') return n.text ?? '';
  const leaf = LEAF_TEXT[n.type];
  if (leaf) return leaf(n.attrs ?? {});
  return (n.content ?? []).map(inlineText).join('');
}

export function textblockText(n: DocNode): string {
  return (n.content ?? []).map(inlineText).join('');
}

/** Every textblock in document order (wherever it sits: lists, quotes, table cells). */
export function collectTextblocks(doc: DocNode): DocNode[] {
  const out: DocNode[] = [];
  const walk = (n: DocNode) => {
    if (isTextblock(n)) { out.push(n); return; }
    (n.content ?? []).forEach(walk);
  };
  walk(doc);
  return out;
}

/** A margin note anchored to a character range inside one textblock. */
export interface Anchor {
  thought: Thought;
  /** 1-based number used for footnotes and on the public page. */
  n: number;
  start: number;
  end: number;
}

export interface Anchoring {
  /** Anchors per textblock node, ordered by start. */
  byBlock: Map<DocNode, Anchor[]>;
  /** Notes whose sentence is no longer in the text. */
  unanchored: Thought[];
  /** All anchored notes in reading order (n = index + 1). */
  ordered: Anchor[];
}

/**
 * Place notes on their quotes (shared quote matching, blockId as the hint) and number them
 * in reading order. Dismissed notes are never placed.
 */
export function anchorThoughts(doc: DocNode, thoughts: Thought[]): Anchoring {
  const blocks = collectTextblocks(doc);
  const texts = blocks.map(textblockText);
  const ids = blocks.map((b) => (b.attrs?.[BLOCK_ID_ATTR] as string | undefined) ?? null);
  const placed: { thought: Thought; block: number; start: number; end: number }[] = [];
  const unanchored: Thought[] = [];
  for (const t of thoughts) {
    if (t.status === 'dismissed') continue;
    const hintIndex = t.blockId ? ids.indexOf(t.blockId) : -1;
    const m = findQuote(texts, t.quote, hintIndex >= 0 ? { blockIndex: hintIndex, occurrence: t.occurrence } : undefined);
    if (!m) { unanchored.push(t); continue; }
    placed.push({ thought: t, block: m.blockIndex, start: m.start, end: m.end });
  }
  placed.sort((a, b) => a.block - b.block || a.start - b.start || a.end - b.end || a.thought.createdAt - b.thought.createdAt);
  const byBlock = new Map<DocNode, Anchor[]>();
  const ordered: Anchor[] = placed.map((p, i) => {
    const a: Anchor = { thought: p.thought, n: i + 1, start: p.start, end: p.end };
    const list = byBlock.get(blocks[p.block]) ?? [];
    list.push(a);
    byBlock.set(blocks[p.block], list);
    return a;
  });
  return { byBlock, unanchored, ordered };
}

// ---------- inline segmentation ----------

/** A run of inline content with uniform marks and uniform highlight state. */
export type Segment =
  | { kind: 'text'; text: string; marks: DocMark[]; anchors: Anchor[] }
  | { kind: 'leaf'; node: DocNode; anchors: Anchor[] }
  /** Zero-width point after which an anchor's quote ends (footnote reference position). */
  | { kind: 'end'; anchor: Anchor };

/**
 * Split a textblock's inline content at every anchor boundary. Text keeps its marks; each
 * segment knows which anchors cover it, and an `end` segment marks where each quote ends.
 */
export function segmentInline(block: DocNode, anchors: Anchor[] = []): Segment[] {
  const cuts = new Set<number>();
  for (const a of anchors) { cuts.add(a.start); cuts.add(a.end); }
  const out: Segment[] = [];
  const covering = (from: number, to: number) => anchors.filter((a) => a.start < to && a.end > from && to > from);
  const emitEnds = (at: number) => {
    for (const a of anchors) if (a.end === at) out.push({ kind: 'end', anchor: a });
  };
  let pos = 0;
  for (const node of block.content ?? []) {
    if (node.type === 'text') {
      const text = node.text ?? '';
      const local = [...cuts].filter((c) => c > pos && c < pos + text.length).sort((x, y) => x - y);
      let from = pos;
      for (const c of [...local, pos + text.length]) {
        if (c > from) out.push({ kind: 'text', text: text.slice(from - pos, c - pos), marks: node.marks ?? [], anchors: covering(from, c) });
        emitEnds(c);
        from = c;
      }
      pos += text.length;
    } else {
      const len = inlineText(node).length;
      out.push({ kind: 'leaf', node, anchors: len ? covering(pos, pos + len) : [] });
      pos += len;
      emitEnds(pos);
    }
  }
  if ((block.content ?? []).length === 0) emitEnds(0);
  // An anchor may be reported twice when it ends exactly at a node boundary; keep the first.
  const seen = new Set<Anchor>();
  return out.filter((s) => {
    if (s.kind !== 'end') return true;
    if (seen.has(s.anchor)) return false;
    seen.add(s.anchor);
    return true;
  });
}

// ---------- small shared helpers ----------

/** Only http(s) and mailto links survive; anything else (javascript:, data:, …) is dropped. */
export function safeHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const h = href.trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (/^\/(?!\/)/.test(h)) return h; // same-origin path
  if (/^#[\w-]*$/.test(h)) return h;
  return null;
}

/** Images: our own asset URLs (optionally rewritten), data images, and https. */
export function safeImageSrc(src: unknown, rewrite?: (src: string) => string): string | null {
  if (typeof src !== 'string') return null;
  const s = src.trim();
  const own = /^\/api\/assets\/([A-Za-z0-9_-]{8,64})(?:\?.*)?$/.exec(s);
  if (own) return rewrite ? rewrite(`/api/assets/${own[1]}`) : `/api/assets/${own[1]}`;
  if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  if (/^https:\/\//i.test(s)) return s;
  return null;
}

/** Visible notes: open and resolved (dismissed never leave the note). */
export function exportableThoughts(thoughts: Thought[]): Thought[] {
  return thoughts.filter((t) => t.status === 'open' || t.status === 'resolved');
}

export function slugify(title: string): string {
  const s = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'note';
}
