// OWNER: S06 editor. The "/" block menu (state in extensions/slash.ts).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { useStore } from '../lib/store';
import { filterSlashCommands, runSlashCommand, slashKey, slashUi, type SlashState } from './extensions/slash';

const MENU_ID = 'ed-slash-menu';

export function SlashMenu({ editor }: { editor: Editor }) {
  const [st, setSt] = useState<SlashState | null>(null);
  const index = useStore(slashUi, (s) => s.index);
  const listRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);

  useEffect(() => {
    const update = () => {
      const next = slashKey.getState(editor.state) ?? null;
      setSt((prev) => {
        if (!next?.active) return prev?.active ? null : prev;
        if (prev && prev.active && prev.query === next.query && prev.from === next.from && prev.to === next.to) return prev;
        if (!prev || prev.query !== next.query) slashUi.patch({ index: 0 });
        return next;
      });
    };
    const onBlur = () => setSt(null);
    editor.on('transaction', update);
    editor.on('blur', onBlur);
    return () => {
      editor.off('transaction', update);
      editor.off('blur', onBlur);
    };
  }, [editor]);

  const items = st?.active ? filterSlashCommands(st.query, editor) : [];
  const open = !!st?.active && items.length > 0;

  useLayoutEffect(() => {
    if (!open || !st) {
      setPos(null);
      return;
    }
    try {
      const c = editor.view.coordsAtPos(st.from);
      const menuH = Math.min(340, 44 * items.length + 16);
      const above = c.bottom + menuH + 12 > window.innerHeight && c.top > menuH + 12;
      const left = Math.max(8, Math.min(c.left - 8, window.innerWidth - 300));
      setPos({ top: above ? c.top - 6 : c.bottom + 6, left, above });
    } catch {
      setPos(null);
    }
  }, [open, st, items.length, editor]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  // Tell assistive tech which row is highlighted while focus stays in the text.
  useEffect(() => {
    const dom = editor.view.dom;
    if (open) {
      dom.setAttribute('aria-controls', MENU_ID);
      dom.setAttribute('aria-activedescendant', `${MENU_ID}-${items[Math.min(index, items.length - 1)]?.id ?? ''}`);
    } else {
      dom.removeAttribute('aria-activedescendant');
      dom.removeAttribute('aria-controls');
    }
  }, [open, index, items, editor]);

  if (!open || !pos) return null;
  const active = Math.min(index, items.length - 1);

  return (
    <div
      ref={listRef}
      id={MENU_ID}
      className={`ed-slash${pos.above ? ' is-above' : ''}`}
      data-testid="slash-menu"
      role="listbox"
      aria-label="Insert a block"
      style={{ top: pos.top, left: pos.left }}
    >
      {items.map((c, i) => (
        <div
          key={c.id}
          id={`${MENU_ID}-${c.id}`}
          data-index={i}
          role="option"
          aria-selected={i === active}
          className={`ed-slash-item${i === active ? ' is-active' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            runSlashCommand(editor, c);
          }}
          onMouseEnter={() => slashUi.patch({ index: i })}
        >
          <span className="ed-slash-glyph" aria-hidden="true">
            {c.glyph}
          </span>
          <span className="ed-slash-text">
            <span className="ed-slash-label">{c.label}</span>
            <span className="ed-slash-hint">{c.hint}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
