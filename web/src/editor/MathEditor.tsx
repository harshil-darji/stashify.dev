// OWNER: S06 editor. Small in-place editor for a formula (opened by clicking it, or from the "/" menu).
// Enter saves, Shift+Enter adds a line (block math), Escape cancels; an empty formula is removed.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import katex from 'katex';
import type { Editor } from '@tiptap/react';
import { useStore } from '../lib/store';
import { mathEditStore } from './extensions/math';

export function MathEditor({ editor }: { editor: Editor }) {
  const st = useStore(mathEditStore, (s) => s);
  const [value, setValue] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (st.open) setValue(st.latex);
  }, [st.open, st.latex, st.pos]);

  useLayoutEffect(() => {
    if (!st.open) return;
    try {
      const dom = editor.view.nodeDOM(st.pos) as HTMLElement | null;
      const r = dom?.getBoundingClientRect?.() ?? editor.view.coordsAtPos(st.pos);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - 360));
      setPos({ top: r.bottom + 8, left });
    } catch {
      setPos({ top: 120, left: 120 });
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [st.open, st.pos, editor]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el || !st.open) return;
    try {
      katex.render(value || '\\square', el, { throwOnError: false, displayMode: st.kind === 'block', strict: 'ignore', trust: false });
    } catch {
      el.textContent = value;
    }
  }, [value, st.open, st.kind]);

  if (!st.open || !pos) return null;

  const close = () => {
    mathEditStore.patch({ open: false });
    editor.commands.focus();
  };

  const commit = () => {
    const latex = value.trim();
    const node = editor.state.doc.nodeAt(st.pos);
    const expected = st.kind === 'block' ? 'blockMath' : 'inlineMath';
    if (node && node.type.name === expected) {
      if (!latex) {
        if (st.kind === 'block') editor.chain().deleteBlockMath({ pos: st.pos }).run();
        else editor.chain().deleteInlineMath({ pos: st.pos }).run();
      } else if (st.kind === 'block') editor.chain().updateBlockMath({ pos: st.pos, latex }).run();
      else editor.chain().updateInlineMath({ pos: st.pos, latex }).run();
      // Put the cursor right after the formula.
      const after = st.pos + (latex ? node.nodeSize : 0);
      editor.chain().focus().setTextSelection(Math.min(after, editor.state.doc.content.size)).run();
    }
    mathEditStore.patch({ open: false });
  };

  return (
    <div className="ed-math" role="dialog" aria-label="Edit formula" data-testid="math-editor" style={{ top: pos.top, left: pos.left }}>
      <textarea
        ref={inputRef}
        className="ed-math-input"
        aria-label="Formula in LaTeX"
        spellCheck={false}
        rows={st.kind === 'block' ? 3 : 1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          } else if (e.key === 'Enter' && !(e.shiftKey && st.kind === 'block')) {
            e.preventDefault();
            commit();
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) commit();
        }}
      />
      <div className="ed-math-preview" ref={previewRef} aria-hidden="true" />
      <div className="ed-math-hint">Enter to save · Esc to cancel</div>
    </div>
  );
}
