// OWNER: S06 editor. The "/" menu: type "/" at the start of a line or after a space, then filter
// by typing ("/tab" → Table). Arrow keys move, Enter or Tab picks, Escape closes.
// State lives in a ProseMirror plugin; SlashMenu.tsx renders it.
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { createStore } from '../../lib/store';
import { openMathEditor } from './math';

export interface SlashCommand {
  id: string;
  label: string;
  hint: string;
  /** Extra words that match the filter. */
  keywords: string[];
  /** Short glyph shown in the menu (plain text, no icons font). */
  glyph: string;
  run: (editor: Editor) => void;
  /** Only offered inside this context (table edits). */
  onlyIn?: 'table';
  /** Not offered inside this context (no tables inside tables). */
  notIn?: 'table';
}

/**
 * Opens the image picker. S17's image extension provides a `pickImage` command (upload + insert);
 * without it, the chosen file is handed to the paste pipeline.
 */
export function pickImage(editor: Editor): void {
  const cmds = editor.commands as unknown as Record<string, (() => boolean) | undefined>;
  if (typeof cmds.pickImage === 'function') {
    cmds.pickImage();
    return;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/webp';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch {
      /* no DataTransfer: images can still be pasted or dropped */
    }
  });
  input.click();
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'text', label: 'Text', hint: 'Plain paragraph', keywords: ['paragraph', 'body', 'p'], glyph: '¶', run: (e) => e.chain().focus().setParagraph().run() },
  { id: 'h1', label: 'Heading 1', hint: 'Big section title', keywords: ['title', 'h1', '#'], glyph: 'H1', run: (e) => e.chain().focus().setHeading({ level: 1 }).run() },
  { id: 'h2', label: 'Heading 2', hint: 'Section', keywords: ['subtitle', 'h2', '##'], glyph: 'H2', run: (e) => e.chain().focus().setHeading({ level: 2 }).run() },
  { id: 'h3', label: 'Heading 3', hint: 'Subsection', keywords: ['h3', '###'], glyph: 'H3', run: (e) => e.chain().focus().setHeading({ level: 3 }).run() },
  { id: 'bullets', label: 'Bulleted list', hint: 'Simple points', keywords: ['ul', 'unordered', 'list', 'bullet'], glyph: '•', run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: 'numbers', label: 'Numbered list', hint: 'Steps in order', keywords: ['ol', 'ordered', 'list', 'number'], glyph: '1.', run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: 'tasks', label: 'Task list', hint: 'Things to tick off', keywords: ['todo', 'checkbox', 'check', 'task'], glyph: '☐', run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: 'quote', label: 'Quote', hint: 'Set a passage apart', keywords: ['blockquote', 'citation'], glyph: '❝', run: (e) => e.chain().focus().setParagraph().toggleBlockquote().run() },
  { id: 'code', label: 'Code', hint: 'Monospaced, highlighted', keywords: ['codeblock', 'fence', 'snippet', 'pre'], glyph: '{}', run: (e) => e.chain().focus().setCodeBlock().run() },
  { id: 'table', label: 'Table', hint: 'Three by three, with a header', keywords: ['grid', 'rows', 'columns'], glyph: '▦', notIn: 'table', run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  {
    id: 'math',
    label: 'Math block',
    hint: 'A centred formula',
    keywords: ['equation', 'latex', 'katex', 'formula', '$$'],
    glyph: '∑',
    run: (e) => {
      const latex = 'a^2 + b^2 = c^2';
      e.chain().focus().insertBlockMath({ latex }).run();
      // Open the editor on the formula nearest the cursor (the one just inserted).
      const at = e.state.selection.from;
      let found = -1;
      e.state.doc.descendants((n, p) => {
        if (n.type.name === 'blockMath' && (found === -1 || Math.abs(p - at) < Math.abs(found - at))) found = p;
        return !n.isTextblock;
      });
      if (found !== -1) openMathEditor('block', found, latex);
    },
  },
  {
    id: 'inline-math',
    label: 'Inline math',
    hint: 'A formula inside the line',
    keywords: ['equation', 'latex', '$'],
    glyph: '𝑥',
    run: (e) => {
      const pos = e.state.selection.from;
      const latex = 'x';
      e.chain().focus().insertInlineMath({ latex, pos }).run();
      openMathEditor('inline', pos, latex);
    },
  },
  { id: 'divider', label: 'Divider', hint: 'A quiet rule between parts', keywords: ['hr', 'rule', 'line', 'separator', '---'], glyph: '—', run: (e) => e.chain().focus().setHorizontalRule().run() },
  { id: 'image', label: 'Image', hint: 'Upload a picture', keywords: ['picture', 'photo', 'img', 'upload'], glyph: '▨', run: (e) => pickImage(e) },
  // Inside a table only.
  { id: 'row-below', label: 'Add row below', hint: 'Table', keywords: ['table', 'row', 'insert'], glyph: '↧', onlyIn: 'table', run: (e) => e.chain().focus().addRowAfter().run() },
  { id: 'col-right', label: 'Add column right', hint: 'Table', keywords: ['table', 'column', 'insert'], glyph: '↦', onlyIn: 'table', run: (e) => e.chain().focus().addColumnAfter().run() },
  { id: 'row-delete', label: 'Delete row', hint: 'Table', keywords: ['table', 'row', 'remove'], glyph: '⤒', onlyIn: 'table', run: (e) => e.chain().focus().deleteRow().run() },
  { id: 'col-delete', label: 'Delete column', hint: 'Table', keywords: ['table', 'column', 'remove'], glyph: '⇤', onlyIn: 'table', run: (e) => e.chain().focus().deleteColumn().run() },
  { id: 'header-row', label: 'Toggle header row', hint: 'Table', keywords: ['table', 'header', 'heading'], glyph: '▤', onlyIn: 'table', run: (e) => e.chain().focus().toggleHeaderRow().run() },
  { id: 'table-delete', label: 'Delete table', hint: 'Table', keywords: ['table', 'remove'], glyph: '✕', onlyIn: 'table', run: (e) => e.chain().focus().deleteTable().run() },
];

function inTable(editor: Editor): boolean {
  return editor.isActive('table');
}

/** Commands matching the query (label/id/keyword prefix first, then substring), in context. */
export function filterSlashCommands(query: string, editor?: Editor): SlashCommand[] {
  const q = query.trim().toLowerCase();
  const table = !!editor && inTable(editor);
  const available = SLASH_COMMANDS.filter((c) => (c.onlyIn === 'table' ? table : c.notIn === 'table' ? !table : true));
  if (!q) return available;
  const starts: SlashCommand[] = [];
  const contains: SlashCommand[] = [];
  for (const c of available) {
    const words = [c.label.toLowerCase(), c.id, ...c.keywords];
    if (words.some((w) => w.startsWith(q))) starts.push(c);
    else if (words.some((w) => w.includes(q))) contains.push(c);
  }
  return [...starts, ...contains];
}

export interface SlashState {
  active: boolean;
  /** Document range of "/query" (replaced when a command runs). */
  from: number;
  to: number;
  query: string;
}

const INACTIVE: SlashState = { active: false, from: 0, to: 0, query: '' };

export const slashKey = new PluginKey<SlashState>('slashMenu');

/** UI-side state: highlighted row. */
export const slashUi = createStore<{ index: number; dismissedAt: number | null }>({ index: 0, dismissedAt: null });

function inCode(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 0; d--) if ($from.node(d).type.spec.code) return true;
  return false;
}

/** Find "/query" ending at the cursor. Exported for tests. */
export function matchSlash(state: EditorState): SlashState {
  const { selection } = state;
  if (!selection.empty || inCode(state)) return INACTIVE;
  const $from = selection.$from;
  if (!$from.parent.isTextblock) return INACTIVE;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const m = /(^|\s)\/([\p{L}\p{N}-]{0,24})$/u.exec(before);
  if (!m) return INACTIVE;
  const start = $from.pos - m[2].length - 1;
  return { active: true, from: start, to: $from.pos, query: m[2] };
}

export function runSlashCommand(editor: Editor, cmd: SlashCommand): void {
  const st = slashKey.getState(editor.state);
  if (st?.active) editor.chain().focus().deleteRange({ from: st.from, to: st.to }).run();
  cmd.run(editor);
  slashUi.patch({ index: 0 });
}

export function slashExtension() {
  return Extension.create({
    name: 'slashMenu',
    // Ahead of the default keymaps so Enter/Tab/arrows reach the menu first while it is open.
    priority: 1000,
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin<SlashState>({
          key: slashKey,
          state: {
            init: () => INACTIVE,
            apply(tr, prev, old, next) {
              const meta = tr.getMeta(slashKey) as { close?: boolean } | undefined;
              if (meta?.close) return INACTIVE;
              const m = matchSlash(next);
              if (!m.active) return INACTIVE;
              // Stay open while the user keeps typing or moving inside the same "/query".
              if (prev.active && tr.mapping.map(prev.from) === m.from) return m;
              if (!tr.docChanged) return INACTIVE; // the cursor landed on an old slash
              // Open only when this change created the "/…" (not when typing after a dismissed one).
              const before = matchSlash(old);
              if (before.active && tr.mapping.map(before.from) === m.from) return INACTIVE;
              return m;
            },
          },
          props: {
            handleKeyDown(view, event) {
              const st = slashKey.getState(view.state);
              if (!st?.active) return false;
              const items = filterSlashCommands(st.query, editor);
              const ui = slashUi.get();
              if (event.key === 'Escape') {
                view.dispatch(view.state.tr.setMeta(slashKey, { close: true }));
                return true;
              }
              if (!items.length) return false;
              if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
                slashUi.patch({ index: (ui.index + 1) % items.length });
                return true;
              }
              if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
                slashUi.patch({ index: (ui.index - 1 + items.length) % items.length });
                return true;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const cmd = items[Math.min(ui.index, items.length - 1)];
                runSlashCommand(editor, cmd);
                return true;
              }
              return false;
            },
          },
        }),
      ];
    },
  });
}
