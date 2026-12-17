// OWNER: S06 editor. REGISTRY of Tiptap extensions. Other slices own their extension files
// and S06 imports them here (anchors: S07, images: S17). Keep the call signatures below.
import { flattenExtensions, mergeAttributes, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration';
import UniqueID from '@tiptap/extension-unique-id';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Highlight from '@tiptap/extension-highlight';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import Typography from '@tiptap/extension-typography';
import Image from '@tiptap/extension-image';
import type * as Y from 'yjs';
import { createLowlight, common } from 'lowlight';
import type { YDoc } from '../../sync/noteDoc';
import { anchorsExtension } from '../../anchoring/anchorsExtension';
import { imageExtension } from '../../images/imageExtension';
import { BLOCK_ID_ATTR, TEXTBLOCK_TYPES, Y_BODY_FIELD } from '../../../../shared/doc';
import { mathExtensions } from './math';
import { markdownPasteExtension } from './markdownPaste';
import { slashExtension } from './slash';
import { aiKeysExtension } from './aiKeys';

export interface ExtensionOptions {
  noteId: string;
  ydoc: YDoc;
  placeholder?: string;
}

/** Shared lowlight instance (highlight.js "common" set: ~35 popular languages). */
export const lowlight = createLowlight(common);

export const DEFAULT_PLACEHOLDER = 'Start writing. Type / for headings, lists, tables and more.';

/** New block id: short, url-safe, random. */
function newBlockId(): string {
  const bytes = new Uint8Array(9);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'[b & 63];
  return `b${s}`;
}

export function buildExtensions(opts: ExtensionOptions): AnyExtension[] {
  const placeholder = opts.placeholder ?? DEFAULT_PLACEHOLDER;
  const others: AnyExtension[] = [anchorsExtension(), imageExtension({ noteId: opts.noteId })];
  // S17 may ship its own `image` node inside imageExtension; only add ours when it doesn't.
  const hasImageNode = flattenExtensions(others).some((e) => e.name === 'image');

  const list: AnyExtension[] = [
    StarterKit.configure({
      undoRedo: false, // Collaboration brings a Yjs-aware undo
      codeBlock: false, // CodeBlockLowlight below
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        autolink: true,
        linkOnPaste: true,
        openOnClick: false,
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
      dropcursor: { color: 'var(--anchor)', width: 2 },
    }),
    Collaboration.configure({ document: opts.ydoc as unknown as Y.Doc, field: Y_BODY_FIELD }),
    UniqueID.configure({
      attributeName: BLOCK_ID_ATTR,
      types: [...TEXTBLOCK_TYPES],
      generateID: () => newBlockId(),
      filterTransaction: (tr) => !isChangeOrigin(tr),
    }),
    Placeholder.configure({
      placeholder: ({ editor, node, pos }) => {
        if (node.type.name === 'heading') return `Heading ${String(node.attrs.level ?? '')}`.trim();
        if (node.type.name === 'codeBlock') return '';
        const doc = editor.state.doc;
        const onlyBlock = doc.childCount === 1 && pos === 0;
        return onlyBlock ? placeholder : 'Type / for blocks';
      },
      showOnlyCurrent: true,
      includeChildren: false,
    }),
    Markdown.configure({ markedOptions: { gfm: true, breaks: false } }),
    TableKit.configure({ table: { resizable: true, lastColumnResizable: false, cellMinWidth: 64 } }),
    TaskList,
    TaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
    ...mathExtensions(),
    CodeBlockLowlight.extend({
      // Expose the language on <pre> so the corner label can show it.
      renderHTML({ node, HTMLAttributes }) {
        const lang = typeof node.attrs.language === 'string' && node.attrs.language ? node.attrs.language : null;
        return [
          'pre',
          mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, lang ? { 'data-language': lang } : {}),
          ['code', { class: lang ? `${this.options.languageClassPrefix ?? 'language-'}${lang}` : null }, 0],
        ];
      },
    }).configure({ lowlight, defaultLanguage: null, enableTabIndentation: true, tabSize: 2 }),
    Highlight.configure({ multicolor: false }),
    TextStyle,
    Color,
    // Quotes, dashes, ellipses and arrows only: nothing that rewrites numbers, code or maths.
    Typography.configure({
      copyright: false,
      trademark: false,
      servicemark: false,
      registeredTrademark: false,
      oneHalf: false,
      oneQuarter: false,
      threeQuarters: false,
      plusMinus: false,
      notEqual: false,
      laquo: false,
      raquo: false,
      multiplication: false,
      superscriptTwo: false,
      superscriptThree: false,
    }),
    markdownPasteExtension(),
    slashExtension(),
    aiKeysExtension(),
    ...others,
  ];
  if (!hasImageNode) list.push(Image.configure({ inline: false, allowBase64: false, HTMLAttributes: { class: 'ed-image', loading: 'lazy' } }));
  return list;
}
