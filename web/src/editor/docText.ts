// OWNER: S06 editor. Frozen exports used by S07, S08, S11, S16.
// Client-side twin of server/notes/ytext.ts: same blocks, same text.
import type { Editor } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Block } from '../../../shared/types';
import { BLOCK_ID_ATTR, LEAF_TEXT, TEXTBLOCK_TYPES, joinBlocks } from '../../../shared/doc';

export interface DocBlock extends Block {
  /** Position of the textblock node (before its opening token). */
  pos: number;
  node: PMNode;
}

/** Text of one textblock, with leaf nodes rendered per LEAF_TEXT. */
export function blockText(node: PMNode): string {
  let out = '';
  node.forEach((child) => {
    if (child.isText) out += child.text ?? '';
    else out += LEAF_TEXT[child.type.name]?.(child.attrs) ?? '';
  });
  return out;
}

export function docBlocks(editor: Editor): DocBlock[] {
  const out: DocBlock[] = [];
  editor.state.doc.descendants((node, pos) => {
    if ((TEXTBLOCK_TYPES as readonly string[]).includes(node.type.name)) {
      out.push({ blockId: String(node.attrs[BLOCK_ID_ATTR] ?? ''), type: node.type.name, text: blockText(node), pos, node });
      return false;
    }
    return true;
  });
  return out;
}

export function docText(editor: Editor): string {
  return joinBlocks(docBlocks(editor));
}

/**
 * Map an offset inside a block's text (as produced by blockText) to a document position.
 * Leaf nodes count as their LEAF_TEXT length.
 */
export function blockOffsetToPos(block: DocBlock, offset: number): number {
  let acc = 0;
  let pos = block.pos + 1;
  let result = -1;
  block.node.forEach((child, childOffset) => {
    if (result !== -1) return;
    const len = child.isText ? (child.text ?? '').length : (LEAF_TEXT[child.type.name]?.(child.attrs) ?? '').length;
    if (offset <= acc + len) {
      result = child.isText ? block.pos + 1 + childOffset + (offset - acc) : block.pos + 1 + childOffset + (offset === acc ? 0 : child.nodeSize);
    }
    acc += len;
    pos = block.pos + 1 + childOffset + child.nodeSize;
  });
  return result === -1 ? pos : result;
}
