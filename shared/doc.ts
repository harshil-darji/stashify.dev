// OWNER: planner contract (frozen). Document-shape constants shared by the editor (S06),
// the sync layer (S03, server-side text derivation) and anchoring (S07).

/** Yjs field names inside one note's Y.Doc. */
export const Y_BODY_FIELD = 'default'; // Y.XmlFragment bound by @tiptap/extension-collaboration
export const Y_TITLE_FIELD = 'title'; // Y.Text bound to the title input

/** Attribute holding a stable block id on every textblock node (set by @tiptap/extension-unique-id). */
export const BLOCK_ID_ATTR = 'blockId';

/**
 * A "block" for reading/anchoring is any TEXTBLOCK node (paragraph, heading, codeBlock),
 * wherever it sits (list items, blockquotes, table cells). Quotes never span blocks.
 */
export const TEXTBLOCK_TYPES = ['paragraph', 'heading', 'codeBlock'] as const;

/** Leaf inline nodes and how they appear in block text (client and server must agree). */
export const LEAF_TEXT: Record<string, (attrs: Record<string, unknown>) => string> = {
  hardBreak: () => '\n',
  inlineMath: (a) => `$${String(a.latex ?? '')}$`,
  image: () => '',
};

/** Whole-note plain text: blocks joined by a blank line. */
export function joinBlocks(blocks: { text: string }[]): string {
  return blocks.map((b) => b.text).join('\n\n');
}
