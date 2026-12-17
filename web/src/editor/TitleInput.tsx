// OWNER: S06 editor. Title field bound to Y.Text "title" (shared/doc.ts Y_TITLE_FIELD).
// Enter moves focus into the body. Placeholder "Untitled".
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';
import type { YDoc } from '../sync/noteDoc';
import { Y_TITLE_FIELD } from '../../../shared/doc';
import { noteSession } from '../state/noteSession';

/** Origin for local title edits (so observers can tell them from remote ones). */
export const TITLE_ORIGIN = 'title-input';

/** Minimal edit turning `a` into `b`: one delete and one insert at the first difference. */
export function textDiff(a: string, b: string): { index: number; remove: number; insert: string } {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { index: start, remove: endA - start, insert: b.slice(start, endB) };
}

/** Apply `next` to a Y.Text as a minimal edit (keeps concurrent edits from other tabs). */
export function setYText(ytext: Y.Text, next: string, origin: unknown = TITLE_ORIGIN): void {
  const cur = ytext.toString();
  if (cur === next) return;
  const d = textDiff(cur, next);
  const run = () => {
    if (d.remove) ytext.delete(d.index, d.remove);
    if (d.insert) ytext.insert(d.index, d.insert);
  };
  if (ytext.doc) ytext.doc.transact(run, origin);
  else run();
}

/** Titles are one line: newlines and tabs become spaces. */
function clean(v: string): string {
  return v.replace(/[\r\n\t]+/g, ' ');
}

export function TitleInput({ ydoc, editable = true }: { ydoc: YDoc; editable?: boolean }) {
  const doc = ydoc as unknown as Y.Doc;
  const ytext = doc.getText(Y_TITLE_FIELD);
  const [value, setValue] = useState(() => ytext.toString());
  const ref = useRef<HTMLTextAreaElement>(null);

  // Remote changes (other tabs, the server) flow in; keep the caret where the user was.
  useEffect(() => {
    setValue(ytext.toString());
    const onChange = (ev: Y.YTextEvent, tr: Y.Transaction) => {
      if (tr.origin === TITLE_ORIGIN) return;
      const el = ref.current;
      const next = ytext.toString();
      if (el && document.activeElement === el) {
        let s = el.selectionStart;
        let e = el.selectionEnd;
        let index = 0;
        for (const op of ev.delta) {
          if (op.retain) index += op.retain;
          else if (typeof op.insert === 'string') {
            if (index <= s) s += op.insert.length;
            if (index <= e) e += op.insert.length;
            index += op.insert.length;
          } else if (op.delete) {
            if (index < s) s -= Math.min(op.delete, s - index);
            if (index < e) e -= Math.min(op.delete, e - index);
          }
        }
        setValue(next);
        requestAnimationFrame(() => el.setSelectionRange(s, e));
      } else setValue(next);
    };
    ytext.observe(onChange);
    return () => ytext.unobserve(onChange);
  }, [ytext]);

  // Grow with the text (titles can wrap at 38px).
  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);
  useLayoutEffect(fit, [value, fit]);
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  const focusBody = (where: 'start' | 'end' = 'start') => {
    const ed = noteSession.get().editor;
    if (ed) ed.commands.focus(where);
  };

  return (
    <textarea
      ref={ref}
      className="ed-title"
      data-testid="note-title"
      aria-label="Title"
      placeholder="Untitled"
      rows={1}
      spellCheck
      readOnly={!editable}
      value={value}
      onChange={(e) => {
        const next = clean(e.target.value);
        setValue(next);
        setYText(ytext, next);
      }}
      onKeyDown={(e) => {
        const el = e.currentTarget;
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          focusBody('start');
        } else if (e.key === 'ArrowDown' && el.selectionStart === el.value.length) {
          e.preventDefault();
          focusBody('start');
        }
      }}
    />
  );
}
