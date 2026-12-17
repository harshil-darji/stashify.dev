// OWNER: S06 editor. Full Markdown paste: when the clipboard's plain text looks like Markdown
// (and there is no richer HTML version), parse it with the editor's markdown manager so headings,
// nested lists, task lists, quotes, fenced code, tables, math, links and marks keep their shape.
import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { htmlHasStructure, looksLikeMarkdown, normalizeMarkdown } from '../markdown';

export const markdownPasteKey = new PluginKey('markdownPaste');

/**
 * Block nodes the parser left inside a textblock (an image in the middle of a sentence, when the
 * image node is a block) are lifted out: the textblock splits around them. Empty halves are dropped.
 */
export function liftBlocksOutOfTextblocks(nodes: JSONContent[], isBlock: (type: string) => boolean, isTextblock: (type: string) => boolean): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    const type = node.type ?? '';
    if (isTextblock(type) && node.content?.some((c) => isBlock(c.type ?? ''))) {
      let run: JSONContent[] = [];
      const flush = () => {
        const trimmed = trimRun(run);
        if (trimmed.length) out.push({ ...node, content: trimmed });
        run = [];
      };
      for (const child of node.content) {
        if (isBlock(child.type ?? '')) {
          flush();
          out.push(child);
        } else run.push(child);
      }
      flush();
      continue;
    }
    out.push(node.content ? { ...node, content: liftBlocksOutOfTextblocks(node.content, isBlock, isTextblock) } : node);
  }
  return out;
}

function trimRun(run: JSONContent[]): JSONContent[] {
  const r = run.map((n) => ({ ...n }));
  while (r.length && r[0].type === 'text' && !(r[0].text ?? '').trim()) r.shift();
  while (r.length && r[r.length - 1].type === 'text' && !(r[r.length - 1].text ?? '').trim()) r.pop();
  if (r.length && r[0].type === 'text') r[0].text = (r[0].text ?? '').replace(/^\s+/, '');
  if (r.length && r[r.length - 1].type === 'text') r[r.length - 1].text = (r[r.length - 1].text ?? '').replace(/\s+$/, '');
  return r.filter((n) => n.type !== 'text' || (n.text ?? '').length > 0);
}

/** Parse Markdown into the editor's JSON (top-level block nodes), fitted to the editor's schema. */
export function parseMarkdown(editor: Editor, markdown: string): JSONContent[] {
  const manager = editor.markdown ?? editor.storage.markdown?.manager;
  if (!manager) throw new Error('Markdown extension is not loaded');
  const doc = manager.parse(normalizeMarkdown(markdown));
  const schema = editor.schema;
  const isBlock = (t: string) => !!schema.nodes[t] && !schema.nodes[t].isInline;
  const isTextblock = (t: string) => !!schema.nodes[t]?.isTextblock;
  const nodes = liftBlocksOutOfTextblocks(doc.content ?? [], isBlock, isTextblock);
  return nodes.filter((n) => !(n.type === 'paragraph' && !n.content?.length));
}

/**
 * Insert Markdown at the selection as structured content. Returns false when nothing was inserted.
 * Exported for the slash menu, tests and other callers that want "paste as Markdown".
 */
export function insertMarkdown(editor: Editor, markdown: string): boolean {
  let nodes: JSONContent[];
  try {
    nodes = parseMarkdown(editor, markdown);
  } catch {
    return false;
  }
  if (!nodes.length) return false;
  // One plain paragraph: insert its inline content so it flows into the current line.
  const content: JSONContent | JSONContent[] =
    nodes.length === 1 && nodes[0].type === 'paragraph' ? (nodes[0].content ?? []) : nodes;
  try {
    return editor
      .chain()
      .insertContent(content, { parseOptions: { preserveWhitespace: false }, updateSelection: true })
      .scrollIntoView()
      .run();
  } catch {
    return false; // the browser's own paste takes over
  }
}

function inCodeBlock(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 0; d--) if ($from.node(d).type.spec.code) return true;
  return false;
}

export function markdownPasteExtension() {
  return Extension.create({
    name: 'markdownPaste',
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: markdownPasteKey,
          props: {
            handlePaste(_view, event) {
              const data = event.clipboardData;
              if (!data) return false;
              if (data.files && data.files.length > 0) return false; // images: S17
              if (inCodeBlock(editor)) return false; // code keeps its raw text
              const text = data.getData('text/plain');
              const html = data.getData('text/html');
              if (!looksLikeMarkdown(text)) return false;
              if (htmlHasStructure(html)) return false; // rich HTML from a web page wins
              const ok = insertMarkdown(editor, text);
              if (ok) event.preventDefault();
              return ok;
            },
          },
        }),
      ];
    },
  });
}
