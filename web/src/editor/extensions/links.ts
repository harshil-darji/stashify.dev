// OWNER: S06 editor. Links in the note behave like a good editor's: a plain click places the
// caret (so the words stay editable), Cmd/Ctrl-click or a middle click opens the link in a new
// tab, and in a read-only note a plain click opens it too. Typed or pasted URLs and Markdown
// [text](url) links become links. Only http, https and mailto targets are ever linked or opened
// (shared/url.ts); anything else stays plain words.
import { Extension, getMarkRange, type Editor } from '@tiptap/core';
import type { LinkOptions } from '@tiptap/extension-link';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { normalizeUserUrl, safeUrl } from '../../../../shared/url';
import { EXTERNAL_LINK, openExternal } from '../../lib/links';

export const linkClickKey = new PluginKey('linkClick');

/** Class on the editor while Cmd/Ctrl is held, so links show a pointer and can be opened. */
export const MOD_HELD_CLASS = 'is-link-mod';

/**
 * Whether a link target may be stored in the note. Autolink and paste rules ask with what was
 * typed ("example.com/x" before https:// is added), so a bare domain counts when it normalizes.
 */
export function isAllowedLinkTarget(url: string | null | undefined): boolean {
  if (!url) return false;
  return safeUrl(url) !== null || normalizeUserUrl(url) !== null;
}

/** Options for StarterKit's link mark. */
export const LINK_OPTIONS: Partial<LinkOptions> = {
  autolink: true,
  linkOnPaste: true,
  markdownLinks: true,
  openOnClick: false, // linkClickExtension opens links: only on Cmd/Ctrl-click while editing
  enableClickSelection: false,
  defaultProtocol: 'https',
  HTMLAttributes: { ...EXTERNAL_LINK, rel: `${EXTERNAL_LINK.rel} nofollow` },
  isAllowedUri: (url) => isAllowedLinkTarget(url),
};

/** Whether a mouse event asks to open a link: Cmd-click on a Mac, Ctrl-click elsewhere (either works). */
export function isOpenModifier(e: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>): boolean {
  return e.metaKey || e.ctrlKey;
}

/** The link element under an event target, if it is inside this editor. */
export function linkAt(view: EditorView, target: EventTarget | null): HTMLAnchorElement | null {
  const a = (target as Element | null)?.closest?.('a');
  return a instanceof HTMLAnchorElement && view.dom.contains(a) ? a : null;
}

export function linkClickExtension() {
  return Extension.create({
    name: 'linkClick',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: linkClickKey,
          props: {
            handleClick(view, _pos, event) {
              if (event.button !== 0) return false;
              const a = linkAt(view, event.target);
              if (!a) return false;
              const wantsOpen = isOpenModifier(event) || !view.editable;
              if (!wantsOpen) return false; // a plain click edits: the caret goes where it landed
              openExternal(a.getAttribute('href'));
              return true; // never fall through to the browser, safe target or not
            },
            handleDOMEvents: {
              // The browser must never follow a link in the note by itself: handleClick decides.
              click(view, event) {
                if (linkAt(view, event.target)) event.preventDefault();
                return false;
              },
              auxclick(view, event) {
                if (event.button !== 1) return false;
                const a = linkAt(view, event.target);
                if (!a) return false;
                event.preventDefault();
                openExternal(a.getAttribute('href'));
                return true;
              },
            },
          },
          view(view) {
            const set = (on: boolean) => view.dom.classList.toggle(MOD_HELD_CLASS, on);
            const onKey = (e: KeyboardEvent) => set(isOpenModifier(e));
            const off = () => set(false);
            window.addEventListener('keydown', onKey);
            window.addEventListener('keyup', onKey);
            window.addEventListener('blur', off);
            return {
              destroy() {
                window.removeEventListener('keydown', onKey);
                window.removeEventListener('keyup', onKey);
                window.removeEventListener('blur', off);
                off();
              },
            };
          },
        }),
      ];
    },
  });
}

/** A link in the note: its text range and target. */
export interface LinkRange {
  from: number;
  to: number;
  href: string;
}

/** The whole link around a document position (at its start, inside or at its end), if any. */
export function linkRangeAt(editor: Editor, pos: number): LinkRange | null {
  const type = editor.schema.marks.link;
  if (!type || pos < 0 || pos > editor.state.doc.content.size) return null;
  const $pos = editor.state.doc.resolve(pos);
  const range = getMarkRange($pos, type);
  if (!range) return null;
  const mark = editor.state.doc.nodeAt(range.from)?.marks.find((m) => m.type === type);
  const href = typeof mark?.attrs.href === 'string' ? mark.attrs.href : '';
  return { from: range.from, to: range.to, href };
}

/** The link the caret sits in (an empty selection inside it, or right at its end), if any. */
export function linkAtCaret(editor: Editor): LinkRange | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const range = linkRangeAt(editor, selection.from);
  if (!range || selection.from <= range.from || selection.from > range.to) return null;
  return range;
}

/** The link that a link element in this editor's DOM belongs to. */
export function linkRangeOfElement(editor: Editor, el: HTMLElement): LinkRange | null {
  try {
    const pos = editor.view.posAtDOM(el, 0);
    return linkRangeAt(editor, pos);
  } catch {
    return null;
  }
}
