// OWNER: S03 notes-sync. Frozen export: deriveFromUpdate.
// Derive title + textblocks from a stored Yjs state WITHOUT ProseMirror: walk the
// Y.XmlFragment (shared/doc.ts Y_BODY_FIELD) and collect every element whose nodeName is in
// TEXTBLOCK_TYPES, its blockId attribute and its text (XmlText deltas; LEAF_TEXT for leaf
// elements like hardBreak/inlineMath). MUST produce the same text as web/src/editor/docText.ts.
import type { Block } from '../../shared/types';

export interface DerivedText {
  title: string;
  blocks: Block[];
  /** joinBlocks(blocks) */
  text: string;
}

export function deriveFromUpdate(_state: Uint8Array | null): DerivedText {
  // TODO(S03): implement with yjs once installed.
  return { title: '', blocks: [], text: '' };
}
