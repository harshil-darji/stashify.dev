// OWNER: S06 editor. Bubble menu on text selection: block type, B/I/U/S/code, link, ink colours,
// then the AI actions from web/src/ai/actions.ts: "Look at this" (Mod-Enter), "Ask…", "Sketch it",
// and "Take to chat" (opens the side chat with the passage).
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { NodeSelection, PluginKey } from '@tiptap/pm/state';
import { INK_COLORS, type InkColor } from '../../../shared/types';
import { askAboutSelection, visualizeSelection } from '../ai/actions';
import { useStore } from '../lib/store';
import { sessionStore } from '../state/session';
import { noteSession } from '../state/noteSession';
import { slashKey } from './extensions/slash';
import { hasTextSelection } from './extensions/aiKeys';
import { CHAT_QUOTE_EVENT, type ChatQuoteDetail } from './events';
import { isMac } from './platform';

export const selectionToolbarKey = new PluginKey('selectionToolbar');

type BlockKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'bullet' | 'ordered' | 'task' | 'quote' | 'code';

const BLOCK_OPTIONS: { value: BlockKind; label: string }[] = [
  { value: 'paragraph', label: 'Text' },
  { value: 'h1', label: 'Heading 1' },
  { value: 'h2', label: 'Heading 2' },
  { value: 'h3', label: 'Heading 3' },
  { value: 'bullet', label: 'Bulleted list' },
  { value: 'ordered', label: 'Numbered list' },
  { value: 'task', label: 'Task list' },
  { value: 'quote', label: 'Quote' },
  { value: 'code', label: 'Code' },
];

const INK_LABEL: Record<InkColor, string> = {
  graphite: 'Graphite',
  indigo: 'Indigo',
  moss: 'Moss',
  rust: 'Rust',
  plum: 'Plum',
  teal: 'Teal',
  ochre: 'Ochre',
};

export function inkVar(c: InkColor): string {
  return `var(--ink-${c})`;
}

function currentBlock(editor: Editor): BlockKind {
  if (editor.isActive('codeBlock')) return 'code';
  if (editor.isActive('taskList')) return 'task';
  if (editor.isActive('orderedList')) return 'ordered';
  if (editor.isActive('bulletList')) return 'bullet';
  if (editor.isActive('blockquote')) return 'quote';
  for (const l of [1, 2, 3] as const) if (editor.isActive('heading', { level: l })) return `h${l}` as BlockKind;
  return 'paragraph';
}

function setBlock(editor: Editor, kind: BlockKind): void {
  const c = editor.chain().focus();
  // Leave any list or quote first so the change is the one asked for.
  const base = () => {
    let ch = c;
    if (editor.isActive('taskList')) ch = ch.toggleTaskList();
    else if (editor.isActive('orderedList')) ch = ch.toggleOrderedList();
    else if (editor.isActive('bulletList')) ch = ch.toggleBulletList();
    if (editor.isActive('blockquote')) ch = ch.lift('blockquote');
    return ch;
  };
  switch (kind) {
    case 'paragraph':
      base().setParagraph().run();
      break;
    case 'h1':
    case 'h2':
    case 'h3':
      base().setHeading({ level: Number(kind[1]) as 1 | 2 | 3 }).run();
      break;
    case 'bullet':
      if (!editor.isActive('bulletList')) c.setParagraph().toggleBulletList().run();
      break;
    case 'ordered':
      if (!editor.isActive('orderedList')) c.setParagraph().toggleOrderedList().run();
      break;
    case 'task':
      if (!editor.isActive('taskList')) c.setParagraph().toggleTaskList().run();
      break;
    case 'quote':
      if (!editor.isActive('blockquote')) c.setParagraph().toggleBlockquote().run();
      break;
    case 'code':
      base().setCodeBlock().run();
      break;
  }
}

/** Accept http(s), mailto and site-relative links; add https:// to a bare domain. Null = refuse. */
export function normalizeHref(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^(https?:|mailto:)/i.test(s)) return s;
  if (s.startsWith('/') || s.startsWith('#')) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null; // javascript:, data:, …
  return `https://${s}`;
}

/** Hide the toolbar until the selection changes. */
export function hideToolbar(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(selectionToolbarKey, 'hide'));
}

type Mode = 'main' | 'ask' | 'link' | 'ink';

export function SelectionToolbar({ editor }: { editor: Editor }) {
  const ai = useStore(sessionStore, (s) => s.ai);
  const aiOn = ai?.enabled !== false;
  const aiOffReason = ai?.message || 'AI is off right now. Writing still works.';
  const [mode, setMode] = useState<Mode>('main');
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const mod = isMac() ? '⌘' : 'Ctrl';

  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: currentBlock(e),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      href: String(e.getAttributes('link').href ?? ''),
      color: String(e.getAttributes('textStyle').color ?? ''),
      inCode: e.isActive('codeBlock'),
      sel: `${e.state.selection.from}:${e.state.selection.to}`,
    }),
  });

  // A new selection resets the toolbar to its main row.
  useEffect(() => {
    setMode('main');
  }, [st?.sel]);

  useEffect(() => {
    if (mode === 'ask' || mode === 'link') inputRef.current?.focus();
  }, [mode]);

  const back = () => {
    setMode('main');
    setText('');
    editor.commands.focus();
  };

  const lookAtThis = () => {
    if (!aiOn) return;
    void askAboutSelection(editor);
    hideToolbar(editor);
  };
  const sketchIt = () => {
    if (!aiOn) return;
    void visualizeSelection(editor);
    hideToolbar(editor);
  };
  const sendAsk = () => {
    const msg = text.trim();
    if (!aiOn || !msg) return;
    void askAboutSelection(editor, msg);
    setText('');
    setMode('main');
    hideToolbar(editor);
  };
  const takeToChat = () => {
    const { from, to } = editor.state.selection;
    const quote = editor.state.doc.textBetween(from, to, '\n', ' ').trim();
    if (!quote) return;
    noteSession.patch({ chatOpen: true });
    const detail: ChatQuoteDetail = { quote };
    // The chat panel mounts on chatOpen; give it a frame before handing over the passage.
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(CHAT_QUOTE_EVENT, { detail })));
    hideToolbar(editor);
  };
  const applyLink = () => {
    const href = normalizeHref(text);
    const chain = editor.chain().focus().extendMarkRange('link');
    if (href) chain.setLink({ href }).run();
    else chain.unsetLink().run();
    setText('');
    setMode('main');
  };
  const setInk = (c: InkColor | null) => {
    if (c) editor.chain().focus().setColor(inkVar(c)).run();
    else editor.chain().focus().unsetColor().run();
    setMode('main');
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>, submit: () => void) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      back();
    }
  };

  const onToolbarKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (mode !== 'main') back();
      else {
        editor.commands.focus();
        hideToolbar(editor);
      }
      return;
    }
    // Roving arrows between buttons of the current row.
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), select'));
    const i = items.indexOf(target);
    if (i === -1) return;
    e.preventDefault();
    items[(i + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length]?.focus();
  };

  const markBtn = (name: 'bold' | 'italic' | 'underline' | 'strike' | 'code', label: string, glyph: string, keys: string) => (
    <button
      type="button"
      className={`ed-tb-btn ed-tb-mark ed-tb-${name}`}
      aria-label={label}
      aria-pressed={!!st?.[name]}
      title={`${label} (${keys})`}
      onClick={() => {
        const c = editor.chain().focus();
        if (name === 'bold') c.toggleBold().run();
        else if (name === 'italic') c.toggleItalic().run();
        else if (name === 'underline') c.toggleUnderline().run();
        else if (name === 'strike') c.toggleStrike().run();
        else c.toggleCode().run();
      }}
    >
      {glyph}
    </button>
  );

  const aiTitle = (t: string) => (aiOn ? t : aiOffReason);

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={selectionToolbarKey}
      updateDelay={120}
      options={{ placement: 'top', offset: 10, flip: true, shift: { padding: 12 } }}
      shouldShow={({ editor: e, state, from, to }) => {
        if (!e.isEditable || from === to) return false;
        if (state.selection instanceof NodeSelection) return false;
        if (slashKey.getState(state)?.active) return false;
        return hasTextSelection(e as unknown as Editor);
      }}
      className="ed-toolbar"
      data-testid="selection-toolbar"
      role="toolbar"
      aria-label="Format and ask"
    >
      {/* Key handling lives on an inner element: the menu wrapper re-dispatches events in a form
          whose key getters throw, so React's own synthetic events are used here instead. */}
      <div className="ed-tb-inner" onKeyDown={onToolbarKey}>
        {mode === 'main' && (
          <div className="ed-tb-row">
            {!st?.inCode && (
              <>
                <label className="ed-tb-select-wrap">
                  <span className="ed-sr">Block type</span>
                  <select
                    className="ed-tb-select"
                    value={st?.block ?? 'paragraph'}
                    onChange={(e) => setBlock(editor, e.target.value as BlockKind)}
                    aria-label="Block type"
                  >
                    {BLOCK_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="ed-tb-sep" aria-hidden="true" />
                {markBtn('bold', 'Bold', 'B', `${mod}+B`)}
                {markBtn('italic', 'Italic', 'I', `${mod}+I`)}
                {markBtn('underline', 'Underline', 'U', `${mod}+U`)}
                {markBtn('strike', 'Strikethrough', 'S', `${mod}+Shift+S`)}
                {markBtn('code', 'Inline code', '‹›', `${mod}+E`)}
                <button
                  type="button"
                  className="ed-tb-btn"
                  aria-label={st?.link ? 'Edit link' : 'Add link'}
                  aria-pressed={!!st?.link}
                  title={st?.link ? 'Edit link' : 'Add link'}
                  onClick={() => {
                    setText(st?.href ?? '');
                    setMode('link');
                  }}
                >
                  <LinkGlyph />
                </button>
                <button
                  type="button"
                  className="ed-tb-btn ed-tb-ink-btn"
                  aria-label="Ink colour"
                  aria-haspopup="true"
                  title="Ink colour"
                  onClick={() => setMode('ink')}
                >
                  <span className="ed-tb-ink-dot" style={{ background: st?.color || 'var(--ink)' }} aria-hidden="true" />
                </button>
                <span className="ed-tb-sep" aria-hidden="true" />
              </>
            )}
            <button
              type="button"
              className="ed-tb-btn ed-tb-ai"
              data-testid="toolbar-look"
              disabled={!aiOn}
              title={aiTitle(`Ask ${mod}+Enter`)}
              aria-keyshortcuts={isMac() ? 'Meta+Enter' : 'Control+Enter'}
              onClick={lookAtThis}
            >
              Look at this <kbd className="ed-kbd">{mod}↵</kbd>
            </button>
            <button
              type="button"
              className="ed-tb-btn ed-tb-ai"
              data-testid="toolbar-ask"
              disabled={!aiOn}
              title={aiTitle('Ask a question about this passage')}
              onClick={() => {
                setText('');
                setMode('ask');
              }}
            >
              Ask…
            </button>
            <button
              type="button"
              className="ed-tb-btn ed-tb-ai"
              data-testid="toolbar-sketch"
              disabled={!aiOn}
              title={aiTitle('Draw a small diagram of this')}
              onClick={sketchIt}
            >
              Sketch it
            </button>
            <button
              type="button"
              className="ed-tb-btn ed-tb-ai"
              data-testid="toolbar-chat"
              disabled={!aiOn}
              title={aiTitle('Talk this passage through in the side chat')}
              onClick={takeToChat}
            >
              Take to chat
            </button>
          </div>
        )}

        {mode === 'ask' && (
          <div className="ed-tb-row ed-tb-form">
            <input
              ref={inputRef}
              className="ed-tb-input"
              data-testid="toolbar-ask-input"
              aria-label="Your question about the selected text"
              placeholder="What would you like to know?"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => onInputKey(e, sendAsk)}
            />
            <button type="button" className="ed-tb-btn ed-tb-ai" disabled={!text.trim() || !aiOn} onClick={sendAsk}>
              Ask
            </button>
            <button type="button" className="ed-tb-btn ed-tb-quiet" onClick={back}>
              Cancel
            </button>
          </div>
        )}

        {mode === 'link' && (
          <div className="ed-tb-row ed-tb-form">
            <input
              ref={inputRef}
              className="ed-tb-input"
              aria-label="Link address"
              placeholder="Paste or type a link"
              inputMode="url"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => onInputKey(e, applyLink)}
            />
            <button type="button" className="ed-tb-btn" onClick={applyLink}>
              {text.trim() ? 'Apply' : 'Remove'}
            </button>
            <button type="button" className="ed-tb-btn ed-tb-quiet" onClick={back}>
              Cancel
            </button>
          </div>
        )}

        {mode === 'ink' && (
          <div className="ed-tb-row" role="group" aria-label="Ink colours">
            <button
              type="button"
              className="ed-tb-swatch"
              aria-label="Default ink"
              title="Default ink"
              aria-pressed={!st?.color}
              onClick={() => setInk(null)}
            >
              <span className="ed-tb-ink-dot" style={{ background: 'var(--ink)' }} aria-hidden="true" />
            </button>
            {INK_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className="ed-tb-swatch"
                aria-label={INK_LABEL[c]}
                title={INK_LABEL[c]}
                aria-pressed={st?.color === inkVar(c)}
                onClick={() => setInk(c)}
              >
                <span className="ed-tb-ink-dot" style={{ background: inkVar(c) }} aria-hidden="true" />
              </button>
            ))}
            <button type="button" className="ed-tb-btn ed-tb-quiet" onClick={back}>
              Back
            </button>
          </div>
        )}
      </div>
    </BubbleMenu>
  );
}

function LinkGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
