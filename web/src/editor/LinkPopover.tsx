// OWNER: S06 editor. The small card under a link in the note: its address (which opens it), and
// Open, Copy, Edit and Remove. It shows while the caret is in a link, or while the pointer rests
// on one. A plain click on a link only places the caret, so this is how a link is opened without
// a modifier key (Cmd/Ctrl-click opens it directly, see extensions/links.ts).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Editor } from '@tiptap/react';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { normalizeUserUrl, safeUrl } from '../../../shared/url';
import { EXTERNAL_LINK, openExternal } from '../lib/links';
import { copyText } from '../threads/actions';
import { linkAt, linkAtCaret, linkRangeOfElement, type LinkRange } from './extensions/links';
import { isMac } from './platform';

const HOVER_SHOW_MS = 250;
const HOVER_HIDE_MS = 300;

interface Target extends LinkRange {
  el: HTMLElement;
}

/** The <a> the editor drew for a link range. */
function elementOf(editor: Editor, range: LinkRange): HTMLElement | null {
  try {
    const { node } = editor.view.domAtPos(range.from + 1);
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
    const a = el?.closest('a');
    return a && editor.view.dom.contains(a) ? a : null;
  } catch {
    return null;
  }
}

function sameRange(a: LinkRange | null, b: LinkRange | null): boolean {
  return !!a && !!b && a.from === b.from && a.to === b.to && a.href === b.href;
}

export function LinkPopover({ editor }: { editor: Editor }) {
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((n) => n + 1), []);
  const [hover, setHover] = useState<HTMLAnchorElement | null>(null);
  const [editing, setEditing] = useState<Target | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [dismissed, setDismissed] = useState<LinkRange | null>(null);
  const floating = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);

  const clearTimers = () => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(hideTimer.current);
  };
  const scheduleHide = useCallback(() => {
    window.clearTimeout(showTimer.current);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(null), HOVER_HIDE_MS);
  }, []);

  // Follow the editor: the caret moving, typing, focus coming and going.
  useEffect(() => {
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) setHover(null);
      rerender();
    };
    editor.on('transaction', onTransaction);
    editor.on('focus', rerender);
    editor.on('blur', rerender);
    return () => {
      editor.off('transaction', onTransaction);
      editor.off('focus', rerender);
      editor.off('blur', rerender);
    };
  }, [editor, rerender]);

  // Hover: rest the pointer on a link for a moment to see its card.
  useEffect(() => {
    const dom = editor.view.dom;
    const onOver = (e: MouseEvent) => {
      const a = linkAt(editor.view, e.target);
      if (!a) return;
      window.clearTimeout(hideTimer.current);
      if (a === hover) return;
      window.clearTimeout(showTimer.current);
      showTimer.current = window.setTimeout(() => setHover(a), HOVER_SHOW_MS);
    };
    const onOut = (e: MouseEvent) => {
      const a = linkAt(editor.view, e.target);
      if (!a) return;
      const to = e.relatedTarget as Node | null;
      if (to && (a.contains(to) || floating.current?.contains(to))) return;
      scheduleHide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setHover(null);
      setDismissed(linkAtCaret(editor));
    };
    dom.addEventListener('mouseover', onOver);
    dom.addEventListener('mouseout', onOut);
    dom.addEventListener('keydown', onKey);
    return () => {
      dom.removeEventListener('mouseover', onOver);
      dom.removeEventListener('mouseout', onOut);
      dom.removeEventListener('keydown', onKey);
    };
  }, [editor, hover, scheduleHide]);

  useEffect(() => clearTimers, []);

  // What the card is about: the link being edited, else the one under the pointer, else the caret's.
  let target: Target | null = editing;
  if (!target && hover?.isConnected && editor.state.selection.empty) {
    const range = linkRangeOfElement(editor, hover);
    if (range) target = { ...range, el: hover };
  }
  if (!target && editor.isFocused) {
    const range = linkAtCaret(editor);
    const el = range && !sameRange(range, dismissed) ? elementOf(editor, range) : null;
    if (range && el) target = { ...range, el };
  }
  const targetKey = target ? `${target.from}:${target.to}:${target.href}` : '';

  // A new link: forget "Copied", and a dismissal of another link.
  useEffect(() => {
    setCopied(null);
    if (dismissed && target && !sameRange(dismissed, target)) setDismissed(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  useLayoutEffect(() => {
    const el = floating.current;
    if (!el || !target) return;
    const ref = target.el;
    const update = () => {
      void computePosition(ref, el, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        el.style.left = `${Math.round(x)}px`;
        el.style.top = `${Math.round(y)}px`;
        el.classList.add('is-placed');
      });
    };
    return autoUpdate(ref, el, update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, target?.el]);

  useEffect(() => {
    if (editing) requestAnimationFrame(() => inputRef.current?.select());
  }, [editing]);

  if (!target) return null;
  const t = target;
  const href = safeUrl(t.href);
  const canEdit = editor.isEditable;

  const backToText = (pos: number) => {
    editor.chain().focus().setTextSelection(Math.min(pos, editor.state.doc.content.size)).run();
  };

  const startEdit = () => {
    clearTimers();
    setDraft(t.href);
    setError(null);
    setEditing(t);
  };

  const stopEdit = (caretAt: number) => {
    setEditing(null);
    setError(null);
    setHover(null);
    backToText(caretAt);
  };

  const saveEdit = () => {
    const next = normalizeUserUrl(draft);
    if (!next) {
      setError('Use a web address (https://…) or an email address.');
      return;
    }
    editor.chain().focus().setTextSelection({ from: t.from, to: t.to }).setLink({ href: next }).setTextSelection(t.to).run();
    stopEdit(t.to);
  };

  const remove = () => {
    editor.chain().focus().setTextSelection({ from: t.from, to: t.to }).unsetLink().setTextSelection(t.to).run();
    setHover(null);
  };

  const copy = async () => setCopied((await copyText(t.href)) ? 'yes' : 'no');

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopEdit(t.to);
    }
  };

  // Buttons keep the caret in the note (no focus theft), so the card stays put while used.
  const keepFocus = (e: ReactMouseEvent) => e.preventDefault();

  return (
    <div
      ref={floating}
      className="ed-linkpop"
      role="group"
      aria-label="Link"
      data-testid="link-popover"
      onMouseEnter={() => window.clearTimeout(hideTimer.current)}
      onMouseLeave={() => {
        if (!editing) scheduleHide();
      }}
    >
      {editing ? (
        <form
          className="ed-linkpop-form"
          onSubmit={(e) => {
            e.preventDefault();
            saveEdit();
          }}
        >
          <input
            ref={inputRef}
            className="ed-tb-input ed-linkpop-input"
            type="text"
            inputMode="url"
            aria-label="Link address"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'ed-linkpop-error' : undefined}
            spellCheck={false}
            value={draft}
            data-testid="link-popover-input"
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onKeyDown={onInputKey}
          />
          <button type="submit" className="ed-tb-btn" data-testid="link-save">Save</button>
          <button type="button" className="ed-tb-btn ed-tb-quiet" onClick={() => stopEdit(t.to)}>Cancel</button>
          {error && (
            <p className="ed-linkpop-error" id="ed-linkpop-error" role="alert" data-testid="link-popover-error">{error}</p>
          )}
        </form>
      ) : (
        <div className="ed-linkpop-row">
          {href ? (
            <a className="ed-linkpop-url" href={href} {...EXTERNAL_LINK} title={href} data-testid="link-popover-url">
              {href}
            </a>
          ) : (
            <span className="ed-linkpop-url is-bad" data-testid="link-popover-url">This link can’t be opened</span>
          )}
          <span className="ed-tb-sep" aria-hidden="true" />
          <button
            type="button"
            className="ed-tb-btn"
            data-testid="link-open"
            disabled={!href}
            title={`Open in a new tab (${isMac() ? '⌘' : 'Ctrl'}-click)`}
            onMouseDown={keepFocus}
            onClick={() => openExternal(href)}
          >
            Open
          </button>
          <button type="button" className="ed-tb-btn" data-testid="link-copy" onMouseDown={keepFocus} onClick={() => void copy()}>
            {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Couldn’t copy' : 'Copy'}
          </button>
          {canEdit && (
            <>
              <button type="button" className="ed-tb-btn" data-testid="link-edit" onMouseDown={keepFocus} onClick={startEdit}>
                Edit
              </button>
              <button type="button" className="ed-tb-btn" data-testid="link-remove" onMouseDown={keepFocus} onClick={remove}>
                Remove
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
