// OWNER: S07 anchoring-margin. Pure anchoring pass over a ProseMirror doc: which visible threads
// still find their quote (and where), which are detached, and the decorations that show them.
import type { Node as PMNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Thought } from '../../../shared/types';
import { BLOCK_ID_ATTR, TEXTBLOCK_TYPES } from '../../../shared/doc';
import { findQuoteIn, normalizeWithMap, type NormalizedText } from '../../../shared/anchor';
import { blockOffsetToPos, blockText, type DocBlock } from '../editor/docText';
import type { MarginMode } from './layout';

export interface AnchorRange {
  thoughtId: string;
  from: number;
  to: number;
  blockIndex: number;
  blockId: string;
  /** Position of the textblock node (before its opening token). */
  blockPos: number;
  /** Position right after the textblock (where an inline card goes). */
  blockEnd: number;
}

export interface AnchorPass {
  ranges: AnchorRange[];
  detached: string[];
}

const TEXTBLOCKS = new Set<string>(TEXTBLOCK_TYPES);

// PM nodes are immutable and unchanged blocks keep their identity between transactions, so a
// block's text and normalisation are computed once per node, not once per pass.
const normCache = new WeakMap<PMNode, { text: string; norm: NormalizedText }>();

function blockInfo(node: PMNode): { text: string; norm: NormalizedText } {
  let hit = normCache.get(node);
  if (!hit) {
    const text = blockText(node);
    hit = { text, norm: normalizeWithMap(text) };
    normCache.set(node, hit);
  }
  return hit;
}

/** Textblocks in document order (same set and text as `docBlocks(editor)`). */
export function collectBlocks(doc: PMNode): DocBlock[] {
  const out: DocBlock[] = [];
  doc.descendants((node, pos) => {
    if (TEXTBLOCKS.has(node.type.name)) {
      out.push({ blockId: String(node.attrs[BLOCK_ID_ATTR] ?? ''), type: node.type.name, text: blockInfo(node).text, pos, node });
      return false;
    }
    return true;
  });
  return out;
}

/** Open threads show; resolved ones only when pinned or the "show resolved" toggle is on; dismissed never. */
export function isVisibleThought(t: Thought, showResolved: boolean): boolean {
  if (t.status === 'dismissed') return false;
  if (t.status === 'open') return true;
  return t.pinned || showResolved;
}

/**
 * Anchor every visible thread. A thread's stored block id is only a hint: the quote is looked
 * for in that block first (at its stored occurrence, or the nearest one left), then in the
 * blocks nearest to it. A thread whose quote is nowhere is detached (it comes back on its own
 * when the text returns, e.g. after undo).
 */
export function computeAnchors(doc: PMNode, thoughts: readonly Thought[], opts: { showResolved?: boolean } = {}): AnchorPass {
  const blocks = collectBlocks(doc);
  const norms = blocks.map((b) => blockInfo(b.node).norm);
  const indexById = new Map<string, number>();
  blocks.forEach((b, i) => {
    if (b.blockId && !indexById.has(b.blockId)) indexById.set(b.blockId, i);
  });

  const ranges: AnchorRange[] = [];
  const detached: string[] = [];
  for (const t of thoughts) {
    if (!isVisibleThought(t, !!opts.showResolved)) continue;
    const hint = t.blockId ? indexById.get(t.blockId) : undefined;
    const m = findQuoteIn(norms, t.quote, { blockIndex: hint, occurrence: t.occurrence });
    if (!m) {
      detached.push(t.id);
      continue;
    }
    const b = blocks[m.blockIndex];
    const from = blockOffsetToPos(b, m.start);
    const to = blockOffsetToPos(b, m.end);
    if (!(to > from)) {
      detached.push(t.id);
      continue;
    }
    ranges.push({
      thoughtId: t.id,
      from,
      to,
      blockIndex: m.blockIndex,
      blockId: b.blockId,
      blockPos: b.pos,
      blockEnd: b.pos + b.node.nodeSize,
    });
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to || (a.thoughtId < b.thoughtId ? -1 : 1));
  return { ranges, detached };
}

export interface DecorationOptions {
  activeId: string | null;
  mode: MarginMode;
  /** marks mode: a mark was pressed. */
  onMark?: (thoughtId: string) => void;
  /** inline mode: a host element for inline cards was created / destroyed. */
  onHost?: (key: string, el: HTMLElement, thoughtIds: string[]) => void;
  onHostGone?: (key: string, el: HTMLElement) => void;
}

/** Group ranges by their block, in document order (inline mode: one host per block). */
export function groupByBlock(ranges: readonly AnchorRange[]): { blockPos: number; blockEnd: number; blockId: string; thoughtIds: string[] }[] {
  const by = new Map<number, { blockPos: number; blockEnd: number; blockId: string; thoughtIds: string[] }>();
  for (const r of ranges) {
    let g = by.get(r.blockPos);
    if (!g) {
      g = { blockPos: r.blockPos, blockEnd: r.blockEnd, blockId: r.blockId, thoughtIds: [] };
      by.set(r.blockPos, g);
    }
    g.thoughtIds.push(r.thoughtId);
  }
  return [...by.values()].sort((a, b) => a.blockPos - b.blockPos);
}

export function inlineHostKey(blockId: string, blockPos: number, thoughtIds: readonly string[]): string {
  return `inline:${blockId || `@${blockPos}`}:${thoughtIds.join(',')}`;
}

function markDom(thoughtId: string, active: boolean, onMark?: (id: string) => void): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = active ? 'anchor-mark is-active' : 'anchor-mark';
  b.setAttribute('data-thought-id', thoughtId);
  b.setAttribute('contenteditable', 'false');
  b.setAttribute('aria-label', active ? 'Close margin note' : 'Open margin note');
  b.setAttribute('aria-expanded', active ? 'true' : 'false');
  b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the writer's caret where it is
  b.addEventListener('click', (e) => {
    e.preventDefault();
    onMark?.(thoughtId);
  });
  return b;
}

/** Decorations for one pass: dotted underlines, the active wash, and per-mode widgets. */
export function buildDecorations(doc: PMNode, ranges: readonly AnchorRange[], opts: DecorationOptions): DecorationSet {
  const decos: Decoration[] = [];
  for (const r of ranges) {
    const active = r.thoughtId === opts.activeId;
    decos.push(
      Decoration.inline(
        r.from,
        r.to,
        { class: active ? 'anchor is-active' : 'anchor', 'data-thought-id': r.thoughtId },
        { inclusiveStart: false, inclusiveEnd: false, thoughtId: r.thoughtId },
      ),
    );
    if (opts.mode === 'marks') {
      decos.push(
        Decoration.widget(r.to, () => markDom(r.thoughtId, active, opts.onMark), {
          side: 1,
          key: `mark:${r.thoughtId}`,
          ignoreSelection: true,
          stopEvent: () => true,
        }),
      );
    }
  }
  if (opts.mode === 'inline') {
    for (const g of groupByBlock(ranges)) {
      const key = inlineHostKey(g.blockId, g.blockPos, g.thoughtIds);
      decos.push(
        Decoration.widget(
          g.blockEnd,
          () => {
            const el = document.createElement('div');
            el.className = 'anchor-inline';
            el.setAttribute('contenteditable', 'false');
            el.setAttribute('data-inline-host', key);
            opts.onHost?.(key, el, g.thoughtIds);
            return el;
          },
          {
            side: 1,
            key,
            ignoreSelection: true,
            stopEvent: () => true,
            destroy: (node: Node) => opts.onHostGone?.(key, node as HTMLElement),
          },
        ),
      );
    }
  }
  return DecorationSet.create(doc, decos);
}
