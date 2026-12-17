// OWNER: S03 notes-sync. Frozen export: deriveFromUpdate.
// Derive title + textblocks from a stored Yjs state WITHOUT ProseMirror: walk the
// Y.XmlFragment (shared/doc.ts Y_BODY_FIELD) and collect every element whose nodeName is in
// TEXTBLOCK_TYPES, its blockId attribute and its text (XmlText deltas; LEAF_TEXT for leaf
// elements like hardBreak/inlineMath). MUST produce the same text as web/src/editor/docText.ts.
import * as Y from 'yjs';
import type { Block } from '../../shared/types';
import { BLOCK_ID_ATTR, LEAF_TEXT, TEXTBLOCK_TYPES, Y_BODY_FIELD, Y_TITLE_FIELD, joinBlocks } from '../../shared/doc';

export interface DerivedText {
  title: string;
  blocks: Block[];
  /** joinBlocks(blocks) */
  text: string;
}

const TEXTBLOCKS = new Set<string>(TEXTBLOCK_TYPES);

/** Text of one textblock element: XmlText inserts verbatim, leaf elements per LEAF_TEXT. */
function elementText(el: Y.XmlElement): string {
  let out = '';
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as { insert?: unknown }[]) {
        if (typeof op.insert === 'string') out += op.insert;
      }
    } else if (child instanceof Y.XmlElement) {
      out += LEAF_TEXT[child.nodeName]?.(child.getAttributes() as Record<string, unknown>) ?? '';
    }
  }
  return out;
}

function collect(node: Y.XmlFragment | Y.XmlElement, out: Block[]): void {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (TEXTBLOCKS.has(child.nodeName)) {
      const id = child.getAttribute(BLOCK_ID_ATTR) as unknown;
      out.push({ blockId: id == null ? '' : String(id), type: child.nodeName, text: elementText(child) });
      continue; // textblocks never contain other textblocks
    }
    collect(child, out);
  }
}

/** Title + blocks of an already-loaded doc. */
export function deriveFromDoc(doc: Y.Doc): DerivedText {
  const title = doc.getText(Y_TITLE_FIELD).toString();
  const blocks: Block[] = [];
  collect(doc.getXmlFragment(Y_BODY_FIELD), blocks);
  return { title, blocks, text: joinBlocks(blocks) };
}

export function deriveFromUpdate(state: Uint8Array | null): DerivedText {
  if (!state || state.byteLength === 0) return { title: '', blocks: [], text: '' };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return deriveFromDoc(doc);
  } catch {
    return { title: '', blocks: [], text: '' };
  } finally {
    doc.destroy();
  }
}
