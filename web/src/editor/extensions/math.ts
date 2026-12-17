// OWNER: S06 editor. KaTeX math: inline `$…$` and block `$$…$$`.
// Built on @tiptap/extension-mathematics with two changes:
//  - stricter Markdown tokenizers (Pandoc rules), so "$5 and $10" stays text when pasted;
//  - clicking a formula opens a small in-place editor (MathEditor.tsx) instead of a prompt.
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';
import type { Node as PMNode } from '@tiptap/pm/model';
import { createStore } from '../../lib/store';
import { BLOCK_MATH_RE, INLINE_MATH_RE } from '../markdown';

export interface MathEditState {
  open: boolean;
  kind: 'inline' | 'block';
  pos: number;
  latex: string;
}

/** Which formula is being edited (read by MathEditor.tsx). */
export const mathEditStore = createStore<MathEditState>({ open: false, kind: 'inline', pos: 0, latex: '' });

export function openMathEditor(kind: 'inline' | 'block', pos: number, latex: string): void {
  mathEditStore.set({ open: true, kind, pos, latex });
}

const KATEX_OPTIONS = { throwOnError: false, strict: 'ignore' as const, output: 'htmlAndMathml' as const };

export function mathExtensions() {
  const inline = InlineMath.extend({
    markdownTokenizer: {
      name: 'inlineMath',
      level: 'inline',
      start: (src: string) => {
        const i = src.search(/\$(?!\s)/);
        return i;
      },
      tokenize: (src: string) => {
        if (src.startsWith('$$')) return undefined;
        const m = INLINE_MATH_RE.exec(src);
        if (!m) return undefined;
        return { type: 'inlineMath', raw: m[0], latex: m[1].trim() };
      },
    },
  }).configure({
    katexOptions: KATEX_OPTIONS,
    onClick: (node: PMNode, pos: number) => openMathEditor('inline', pos, String(node.attrs.latex ?? '')),
  });

  const block = BlockMath.extend({
    markdownTokenizer: {
      name: 'blockMath',
      level: 'block',
      start: (src: string) => src.indexOf('$$'),
      tokenize: (src: string) => {
        const m = BLOCK_MATH_RE.exec(src);
        if (!m) return undefined;
        // Swallow the rest of the closing line so it doesn't become an empty paragraph.
        const rest = /^[^\S\n]*\n?/.exec(src.slice(m[0].length));
        return { type: 'blockMath', raw: m[0] + (rest ? rest[0] : ''), latex: m[1].trim() };
      },
    },
  }).configure({
    katexOptions: { ...KATEX_OPTIONS, displayMode: true },
    onClick: (node: PMNode, pos: number) => openMathEditor('block', pos, String(node.attrs.latex ?? '')),
  });

  return [inline, block];
}
