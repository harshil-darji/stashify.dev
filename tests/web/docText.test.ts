// @vitest-environment jsdom
// OWNER: S06 editor. Block text derivation (shared/doc.ts rules) and offset → position mapping.
// The client (docBlocks) and the server (deriveFromUpdate over the Yjs state) must agree exactly.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../web/src/ai/actions', () => ({
  askAboutSelection: vi.fn(async () => {}),
  visualizeSelection: vi.fn(async () => {}),
  replyInThread: vi.fn(async () => {}),
}));
import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import * as Y from 'yjs';
import { makeEditor, paste } from '../../web/src/editor/testHarness';
import { blockOffsetToPos, blockText, docBlocks, docText, type DocBlock } from '../../web/src/editor/docText';
import { BLOCK_ID_ATTR, LEAF_TEXT, TEXTBLOCK_TYPES, Y_BODY_FIELD, joinBlocks } from '../../shared/doc';
import { deriveFromUpdate } from '../../server/notes/ytext';
import { Y_TITLE_FIELD } from '../../shared/doc';
import { Fragment, createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { askAboutSelection, visualizeSelection } from '../../web/src/ai/actions';
import { sessionStore } from '../../web/src/state/session';
import { normalizeHref } from '../../web/src/editor/SelectionToolbar';
import { TitleInput, setYText, textDiff } from '../../web/src/editor/TitleInput';
import { NoteEditor } from '../../web/src/editor/Editor';
import { noteSession } from '../../web/src/state/noteSession';

const t = (text: string, marks?: string[]): JSONContent => ({ type: 'text', text, ...(marks ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

const DOC: JSONContent = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [t('Energy '), { type: 'inlineMath', attrs: { latex: 'E=mc^2' } }] },
    p(t('First line, '), t('bold', ['bold']), t(' end.'), { type: 'hardBreak' }, t('Second line with '), { type: 'inlineMath', attrs: { latex: '\\frac{a}{b}' } }, t(' and more.')),
    p(t('A picture '), { type: 'image', attrs: { src: '/api/assets/a1', alt: 'x' } }, t(' inline.')),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('outer')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('inner'))] }] }] }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(t('done thing'))] }] },
    { type: 'blockquote', content: [p(t('quoted'))] },
    { type: 'codeBlock', attrs: { language: 'js' }, content: [t('const a = 1;\nconst b = 2;')] },
    { type: 'table', content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('H1'))] }, { type: 'tableHeader', content: [p(t('H2'))] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('c1'))] }, { type: 'tableCell', content: [p({ type: 'inlineMath', attrs: { latex: 'x' } })] }] },
    ] },
    { type: 'blockMath', attrs: { latex: '\\sum_i i' } },
    { type: 'horizontalRule' },
    p(),
    p(t('Last '), { type: 'hardBreak' }, { type: 'hardBreak' }, t('word')),
  ],
};

const EXPECTED: { type: string; text: string }[] = [
  { type: 'heading', text: 'Energy $E=mc^2$' },
  { type: 'paragraph', text: 'First line, bold end.\nSecond line with $\\frac{a}{b}$ and more.' },
  { type: 'paragraph', text: 'A picture  inline.' },
  { type: 'paragraph', text: 'outer' },
  { type: 'paragraph', text: 'inner' },
  { type: 'paragraph', text: 'done thing' },
  { type: 'paragraph', text: 'quoted' },
  { type: 'codeBlock', text: 'const a = 1;\nconst b = 2;' },
  { type: 'paragraph', text: 'H1' },
  { type: 'paragraph', text: 'H2' },
  { type: 'paragraph', text: 'c1' },
  { type: 'paragraph', text: '$x$' },
  { type: 'paragraph', text: '' },
  { type: 'paragraph', text: 'Last \n\nword' },
];

let editors: Editor[] = [];
async function fresh(content?: JSONContent) {
  const r = await makeEditor({ content });
  editors.push(r.editor);
  return r;
}
afterEach(() => {
  editors.forEach((e) => e.destroy());
  editors = [];
  document.body.innerHTML = '';
});

/** Inverse of blockOffsetToPos: text offset of a position inside a block. */
function posToOffset(block: DocBlock, pos: number): number {
  const rel = pos - (block.pos + 1);
  return blockText(block.node.cut(0, rel)).length;
}

describe('docBlocks / docText', () => {
  it('collects every textblock in document order with LEAF_TEXT for leaves', async () => {
    const { editor } = await fresh(DOC);
    const blocks = docBlocks(editor);
    expect(blocks.map((b) => ({ type: b.type, text: b.text }))).toEqual(EXPECTED);
    expect(docText(editor)).toBe(joinBlocks(EXPECTED));
    // Only TEXTBLOCK_TYPES, never containers.
    expect(blocks.every((b) => (TEXTBLOCK_TYPES as readonly string[]).includes(b.type))).toBe(true);
  });

  it('every block has a stable, unique id that survives edits elsewhere', async () => {
    const { editor } = await fresh(DOC);
    const before = docBlocks(editor);
    expect(before.every((b) => b.blockId.length > 0)).toBe(true);
    expect(new Set(before.map((b) => b.blockId)).size).toBe(before.length);
    // Type in the middle of the second paragraph: ids don't change.
    editor.commands.insertContentAt(before[1].pos + 3, 'XYZ');
    const after = docBlocks(editor);
    expect(after.map((b) => b.blockId)).toEqual(before.map((b) => b.blockId));
    expect(after[1].text.startsWith('FiXYZrst')).toBe(true);
    // Splitting a block keeps the id on the first half and gives the second half a new one.
    editor.commands.setTextSelection(after[3].pos + 3);
    editor.commands.splitBlock();
    const split = docBlocks(editor);
    expect(split.length).toBe(after.length + 1);
    expect(split[3].blockId).toBe(after[3].blockId);
    expect(split[4].blockId).not.toBe(after[3].blockId);
    expect(new Set(split.map((b) => b.blockId)).size).toBe(split.length);
  });

  it('blockText matches LEAF_TEXT for each leaf type', async () => {
    const { editor } = await fresh(DOC);
    const leaves: PMNode[] = [];
    editor.state.doc.descendants((n) => {
      if (n.isLeaf && !n.isText && n.isInline) leaves.push(n);
      return true;
    });
    const names = new Set(leaves.map((n) => n.type.name));
    for (const name of ['hardBreak', 'inlineMath', 'image']) expect(names).toContain(name);
    for (const n of leaves) expect(LEAF_TEXT[n.type.name], n.type.name).toBeDefined();
  });
});

describe('blockOffsetToPos', () => {
  it('round-trips every offset outside leaf text, including around hardBreak and inlineMath', async () => {
    const { editor } = await fresh(DOC);
    for (const block of docBlocks(editor)) {
      const len = block.text.length;
      // Offsets strictly inside a multi-char leaf rendering (e.g. inside "$x$") are not addressable.
      const inside = new Set<number>();
      let acc = 0;
      block.node.forEach((child) => {
        const l = child.isText ? child.text!.length : (LEAF_TEXT[child.type.name]?.(child.attrs) ?? '').length;
        if (!child.isText) for (let k = acc + 1; k < acc + l; k++) inside.add(k);
        acc += l;
      });
      for (let o = 0; o <= len; o++) {
        const pos = blockOffsetToPos(block, o);
        expect(pos).toBeGreaterThanOrEqual(block.pos + 1);
        expect(pos).toBeLessThanOrEqual(block.pos + block.node.nodeSize - 1);
        if (!inside.has(o)) expect(posToOffset(block, pos), `${block.type} "${block.text}" @${o}`).toBe(o);
      }
    }
  });

  it('maps a quote to the exact document range', async () => {
    const { editor } = await fresh(DOC);
    const blocks = docBlocks(editor);
    const b = blocks[1];
    const quote = 'Second line with $\\frac{a}{b}$ and';
    const start = b.text.indexOf(quote);
    const from = blockOffsetToPos(b, start);
    const to = blockOffsetToPos(b, start + quote.length);
    // The doc slice between from/to renders back to the quote.
    const slice = editor.state.doc.slice(from, to);
    let rendered = '';
    slice.content.forEach((n) => {
      rendered += n.isText ? n.text : (LEAF_TEXT[n.type.name]?.(n.attrs) ?? '');
    });
    expect(rendered).toBe(quote);
    // A position before the hard break points at the break node; the next offset is after it.
    const br = b.text.indexOf('\n');
    expect(editor.state.doc.nodeAt(blockOffsetToPos(b, br))?.type.name).toBe('hardBreak');
    expect(editor.state.doc.nodeAt(blockOffsetToPos(b, br + 1))?.text?.startsWith('Second')).toBe(true);
    // Offset at an inline math start points at the math node.
    const m = b.text.indexOf('$');
    expect(editor.state.doc.nodeAt(blockOffsetToPos(b, m))?.type.name).toBe('inlineMath');
  });

  it('end offset lands at the end of the block, past trailing leaves', async () => {
    const { editor } = await fresh({ type: 'doc', content: [p(t('ab'), { type: 'inlineMath', attrs: { latex: 'q' } })] });
    const [b] = docBlocks(editor);
    expect(b.text).toBe('ab$q$');
    expect(blockOffsetToPos(b, 5)).toBe(b.pos + b.node.nodeSize - 1);
    expect(blockOffsetToPos(b, 2)).toBe(b.pos + 3);
    expect(blockOffsetToPos(b, 99)).toBe(b.pos + b.node.nodeSize - 1);
  });
});

describe('client and server derivation agree', () => {
  /** An independent walk over the Yjs body, written straight from the shared/doc.ts rules. */
  function referenceBlocks(ydoc: Y.Doc): { blockId: string; type: string; text: string }[] {
    const out: { blockId: string; type: string; text: string }[] = [];
    const walk = (n: Y.XmlFragment | Y.XmlElement) => {
      for (const c of n.toArray()) {
        if (!(c instanceof Y.XmlElement)) continue;
        if ((TEXTBLOCK_TYPES as readonly string[]).includes(c.nodeName)) {
          let text = '';
          for (const k of c.toArray()) {
            if (k instanceof Y.XmlText) text += (k.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
            else if (k instanceof Y.XmlElement) text += LEAF_TEXT[k.nodeName]?.(k.getAttributes() as Record<string, unknown>) ?? '';
          }
          out.push({ blockId: String(c.getAttribute(BLOCK_ID_ATTR) ?? ''), type: c.nodeName, text });
        } else walk(c);
      }
    };
    walk(ydoc.getXmlFragment(Y_BODY_FIELD));
    return out;
  }

  const strip = (bs: DocBlock[]) => bs.map((b) => ({ blockId: b.blockId, type: b.type, text: b.text }));

  it('for a hand-built document', async () => {
    const { editor, ydoc } = await fresh(DOC);
    const client = strip(docBlocks(editor));
    expect(referenceBlocks(ydoc)).toEqual(client);
    const server = deriveFromUpdate(Y.encodeStateAsUpdate(ydoc));
    expect(server.blocks).toEqual(client);
    expect(server.text).toBe(docText(editor));
  });

  it('for a pasted Markdown document, after edits, through a second replica', async () => {
    const { editor, ydoc } = await fresh();
    paste(editor, {
      text: '# Title $a$\n\nLine one  \nline two with `code` and **bold**.\n\n- [ ] task\n  - nested\n\n> quote\n\n```ts\nlet x = 1;\n```\n\n| a | b |\n|---|---|\n| $y$ | z |\n',
    });
    editor.commands.focus('end');
    editor.commands.insertContent('Typed at the end.');
    const client = strip(docBlocks(editor));
    expect(client.some((b) => b.text.includes('\n'))).toBe(true);
    expect(client.some((b) => b.text.includes('$a$'))).toBe(true);

    // A second replica (another tab, or the server) sees the same blocks.
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(ydoc));
    expect(referenceBlocks(replica)).toEqual(client);
    expect(deriveFromUpdate(Y.encodeStateAsUpdate(replica)).blocks).toEqual(client);

    // And an editor opened on that replica renders the same blocks.
    const second = await makeEditor({ ydoc: replica });
    editors.push(second.editor);
    expect(strip(docBlocks(second.editor))).toEqual(client);
  });
});

describe('title (Y.Text)', () => {
  it('textDiff finds the minimal edit', () => {
    expect(textDiff('Hello world', 'Hello brave world')).toEqual({ index: 6, remove: 0, insert: 'brave ' });
    expect(textDiff('abc', 'ac')).toEqual({ index: 1, remove: 1, insert: '' });
    expect(textDiff('same', 'same')).toEqual({ index: 4, remove: 0, insert: '' });
    expect(textDiff('', 'new')).toEqual({ index: 0, remove: 0, insert: 'new' });
  });

  it('setYText merges with a concurrent edit from another tab', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.getText(Y_TITLE_FIELD).insert(0, 'Plan');
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    setYText(a.getText(Y_TITLE_FIELD), 'Plan for spring');
    setYText(b.getText(Y_TITLE_FIELD), 'Big Plan');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(a.getText(Y_TITLE_FIELD).toString()).toBe('Big Plan for spring');
    expect(b.getText(Y_TITLE_FIELD).toString()).toBe('Big Plan for spring');
  });

  it('TitleInput writes to and follows the Y.Text title, and the server reads it', async () => {
    const ydoc = new Y.Doc();
    render(createElement(TitleInput, { ydoc }));
    const input = screen.getByTestId('note-title') as HTMLTextAreaElement;
    expect(input.placeholder).toBe('Untitled');
    fireEvent.change(input, { target: { value: 'My essay\non rivers' } });
    expect(ydoc.getText(Y_TITLE_FIELD).toString()).toBe('My essay on rivers');
    expect(deriveFromUpdate(Y.encodeStateAsUpdate(ydoc)).title).toBe('My essay on rivers');
    // A remote change shows up.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    remote.getText(Y_TITLE_FIELD).insert(0, 'Draft: ');
    await act(async () => {
      Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(remote), 'server');
    });
    expect(input.value).toBe('Draft: My essay on rivers');
    cleanup();
  });

  it('Enter in the title moves focus into the body', async () => {
    const ydoc = new Y.Doc();
    render(createElement(Fragment, null, createElement(TitleInput, { ydoc }), createElement(NoteEditor, { noteId: 'n1', ydoc })));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    const ed = noteSession.get().editor;
    expect(ed).not.toBeNull();
    expect(screen.getByTestId('editor').querySelector('.ProseMirror')).not.toBeNull();
    const input = screen.getByTestId('note-title');
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40)); // Tiptap focuses on the next frame
    });
    expect(ed!.isFocused || document.activeElement === ed!.view.dom).toBe(true);
    cleanup();
    expect(noteSession.get().editor).toBeNull();
  });
});

describe('selection toolbar and AI keys', () => {
  async function mountWithText(text: string) {
    const ydoc = new Y.Doc();
    render(createElement(NoteEditor, { noteId: 'n2', ydoc }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    const ed = noteSession.get().editor!;
    ed.commands.setContent({ type: 'doc', content: [p(t(text))] });
    return ed;
  }

  it('Mod-Enter asks about the selection; does nothing without one', async () => {
    vi.mocked(askAboutSelection).mockClear();
    const ed = await mountWithText('The wall is visible from the Moon.');
    ed.commands.setTextSelection(1);
    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(askAboutSelection).not.toHaveBeenCalled();
    ed.commands.setTextSelection({ from: 1, to: 9 });
    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(askAboutSelection).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('Mod-Enter is a no-op when AI is off', async () => {
    vi.mocked(askAboutSelection).mockClear();
    const prev = sessionStore.get().ai;
    sessionStore.patch({ ai: { enabled: false, provider: 'none', model: null, vision: false, webSearch: false, tts: false, message: 'Off', usage: prev?.usage as never } });
    const ed = await mountWithText('Some words to select.');
    ed.commands.setTextSelection({ from: 1, to: 5 });
    ed.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(askAboutSelection).not.toHaveBeenCalled();
    sessionStore.patch({ ai: prev });
    cleanup();
  });

  it('the toolbar shows on a text selection, formats, and runs the AI actions', async () => {
    vi.mocked(askAboutSelection).mockClear();
    vi.mocked(visualizeSelection).mockClear();
    const ed = await mountWithText('Bridges carry loads across rivers.');
    ed.commands.focus();
    await act(async () => {
      ed.commands.setTextSelection({ from: 1, to: 8 });
      await new Promise((r) => setTimeout(r, 250));
    });
    const bar = await screen.findByTestId('selection-toolbar');
    expect(bar.getAttribute('role')).toBe('toolbar');
    fireEvent.click(within(bar).getByRole('button', { name: 'Bold' }));
    expect(ed.isActive('bold')).toBe(true);
    fireEvent.click(within(bar).getByTestId('toolbar-look'));
    expect(askAboutSelection).toHaveBeenCalledTimes(1);
    fireEvent.click(within(bar).getByTestId('toolbar-sketch'));
    expect(visualizeSelection).toHaveBeenCalledTimes(1);
    // "Ask…" opens an inline field; Enter sends the question with the selection.
    fireEvent.click(within(bar).getByTestId('toolbar-ask'));
    const field = within(bar).getByTestId('toolbar-ask-input');
    fireEvent.change(field, { target: { value: 'Which loads?' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(askAboutSelection).toHaveBeenLastCalledWith(ed, 'Which loads?');
    cleanup();
  });

  it('AI buttons are disabled with an explanation when AI is off', async () => {
    const prev = sessionStore.get().ai;
    sessionStore.patch({ ai: { enabled: false, provider: 'none', model: null, vision: false, webSearch: false, tts: false, message: 'AI is paused for this account.', usage: prev?.usage as never } });
    const ed = await mountWithText('Bridges carry loads across rivers.');
    ed.commands.focus();
    await act(async () => {
      ed.commands.setTextSelection({ from: 1, to: 8 });
      await new Promise((r) => setTimeout(r, 250));
    });
    const bar = await screen.findByTestId('selection-toolbar');
    const look = within(bar).getByTestId('toolbar-look') as HTMLButtonElement;
    expect(look.disabled).toBe(true);
    expect(look.title).toBe('AI is paused for this account.');
    // Formatting still works.
    expect((within(bar).getByRole('button', { name: 'Italic' }) as HTMLButtonElement).disabled).toBe(false);
    sessionStore.patch({ ai: prev });
    cleanup();
  });
});

describe('link safety', () => {
  it('normalizeHref refuses script URLs and completes bare domains', () => {
    expect(normalizeHref('javascript:alert(1)')).toBeNull();
    expect(normalizeHref('data:text/html,x')).toBeNull();
    expect(normalizeHref('example.com/x')).toBe('https://example.com/x');
    expect(normalizeHref('https://a.b')).toBe('https://a.b');
    expect(normalizeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(normalizeHref('  ')).toBeNull();
  });
});
