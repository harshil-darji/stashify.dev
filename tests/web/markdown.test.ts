// @vitest-environment jsdom
// OWNER: S06 editor. Markdown paste fidelity (weakness 9/10): every construct keeps its structure.
import { afterEach, describe, expect, it } from 'vitest';
import type { Editor, JSONContent } from '@tiptap/core';
import * as Y from 'yjs';
import { allNodes, findNode, makeEditor, nodeTypes, paste, textOf } from '../../web/src/editor/testHarness';
import { looksLikeMarkdown, normalizeMarkdown, htmlHasStructure } from '../../web/src/editor/markdown';
import { insertMarkdown, liftBlocksOutOfTextblocks } from '../../web/src/editor/extensions/markdownPaste';
import { filterSlashCommands, matchSlash, slashKey, SLASH_COMMANDS } from '../../web/src/editor/extensions/slash';
import { BLOCK_ID_ATTR, TEXTBLOCK_TYPES, Y_BODY_FIELD } from '../../shared/doc';

const FIXTURE = `# The first heading

## A second level

### And a third

A paragraph with **bold**, *italic*, ~~struck~~, \`inline code\`, a [link](https://example.com/page) and $E = mc^2$ inline.
It costs $5 and $10, which is not math.

- apples
- pears
  - green pears
    - very green
- plums

1. first
2. second
   1. second-a

- [ ] write the outline
- [x] find sources
  - [ ] nested task

> A quoted thought
> that spans two lines.

\`\`\`python
def add(a, b):
    return a + b
\`\`\`

| Name | Score |
|:-----|------:|
| Ada  | **12** |
| Lin  | 9 |

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

---

Last line with a hard break${'  '}
right here.
`;

let editors: Editor[] = [];
async function fresh(ydoc?: Y.Doc) {
  const r = await makeEditor({ ydoc });
  editors.push(r.editor);
  return r;
}
afterEach(() => {
  editors.forEach((e) => e.destroy());
  editors = [];
  document.body.innerHTML = '';
});

describe('markdown paste: full fixture', () => {
  it('turns every construct into the right node types', async () => {
    const { editor } = await fresh();
    expect(paste(editor, { text: FIXTURE })).toBe(true);
    const json = editor.getJSON();
    const types = nodeTypes(json);

    // Headings h1-h3 in order.
    const headings = allNodes(json, (n) => n.type === 'heading');
    expect(headings.map((h) => [h.attrs?.level, textOf(h)])).toEqual([
      [1, 'The first heading'],
      [2, 'A second level'],
      [3, 'And a third'],
    ]);

    for (const t of ['bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'blockquote', 'codeBlock', 'table', 'tableRow', 'tableHeader', 'tableCell', 'blockMath', 'inlineMath', 'horizontalRule', 'hardBreak']) {
      expect(types, `missing ${t}`).toContain(t);
    }
  });

  it('keeps marks and links', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const json = editor.getJSON();
    const para = findNode(json, (n) => n.type === 'paragraph' && textOf(n).startsWith('A paragraph with'))!;
    const marked = (mark: string) => (para.content ?? []).filter((c) => c.marks?.some((m) => m.type === mark)).map(textOf);
    expect(marked('bold')).toEqual(['bold']);
    expect(marked('italic')).toEqual(['italic']);
    expect(marked('strike')).toEqual(['struck']);
    expect(marked('code')).toEqual(['inline code']);
    const link = (para.content ?? []).find((c) => c.marks?.some((m) => m.type === 'link'))!;
    expect(textOf(link)).toBe('link');
    expect(link.marks!.find((m) => m.type === 'link')!.attrs!.href).toBe('https://example.com/page');
    // The rendered anchor is safe.
    const a = editor.view.dom.querySelector('a[href="https://example.com/page"]')!;
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('keeps nested bullet and ordered lists', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const json = editor.getJSON();
    const bullets = findNode(json, (n) => n.type === 'bulletList')!;
    expect(bullets.content!.map((li) => textOf(li.content![0]))).toEqual(['apples', 'pears', 'plums']);
    const pears = bullets.content![1];
    const nested = pears.content!.find((c) => c.type === 'bulletList')!;
    expect(textOf(nested.content![0].content![0])).toBe('green pears');
    const deeper = nested.content![0].content!.find((c) => c.type === 'bulletList')!;
    expect(textOf(deeper)).toBe('very green');

    const ordered = findNode(json, (n) => n.type === 'orderedList')!;
    expect(ordered.content!.map((li) => textOf(li.content![0]))).toEqual(['first', 'second']);
    expect(ordered.content![1].content!.some((c) => c.type === 'orderedList')).toBe(true);
  });

  it('keeps task lists with their checked state and nesting', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const json = editor.getJSON();
    const tasks = findNode(json, (n) => n.type === 'taskList')!;
    expect(tasks.content!.map((t) => [textOf(t.content![0]), !!t.attrs?.checked])).toEqual([
      ['write the outline', false],
      ['find sources', true],
    ]);
    const nested = tasks.content![1].content!.find((c) => c.type === 'taskList')!;
    expect(textOf(nested)).toBe('nested task');
    // Checkboxes render.
    expect(editor.view.dom.querySelectorAll('li[data-type="taskItem"] input[type="checkbox"]').length).toBe(3);
  });

  it('keeps quotes, fenced code with its language, and highlights it', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const json = editor.getJSON();
    const quote = findNode(json, (n) => n.type === 'blockquote')!;
    expect(textOf(quote)).toContain('A quoted thought');
    const code = findNode(json, (n) => n.type === 'codeBlock')!;
    expect(code.attrs?.language).toBe('python');
    expect(textOf(code)).toBe('def add(a, b):\n    return a + b');
    const pre = editor.view.dom.querySelector('pre')!;
    expect(pre.getAttribute('data-language')).toBe('python');
    expect(pre.querySelector('code')!.className).toBe('language-python');
    expect(pre.querySelector('.hljs-keyword')).not.toBeNull(); // lowlight decorations
  });

  it('keeps tables: header row, alignment and marks in cells', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const table = findNode(editor.getJSON(), (n) => n.type === 'table')!;
    expect(table.content!.length).toBe(3);
    const [head, row1] = table.content!;
    expect(head.content!.map((c) => [c.type, textOf(c)])).toEqual([
      ['tableHeader', 'Name'],
      ['tableHeader', 'Score'],
    ]);
    expect(row1.content!.map((c) => c.type)).toEqual(['tableCell', 'tableCell']);
    expect(row1.content![1].attrs?.align).toBe('right');
    const bold = findNode(row1.content![1], (n) => n.type === 'text' && !!n.marks?.some((m) => m.type === 'bold'));
    expect(bold?.text).toBe('12');
    expect(editor.view.dom.querySelector('table')).not.toBeNull();
  });

  it('turns $…$ and $$…$$ into KaTeX math, leaves dollar amounts alone', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    const json = editor.getJSON();
    const inline = findNode(json, (n) => n.type === 'inlineMath')!;
    expect(inline.attrs?.latex).toBe('E = mc^2');
    const block = findNode(json, (n) => n.type === 'blockMath')!;
    expect(block.attrs?.latex).toBe('\\int_0^1 x^2 \\, dx = \\frac{1}{3}');
    expect(allNodes(json, (n) => n.type === 'inlineMath').length).toBe(1);
    const money = findNode(json, (n) => n.type === 'paragraph' && textOf(n).includes('It costs'))!;
    expect(textOf(money)).toContain('It costs $5 and $10, which is not math.');
    // KaTeX rendered both.
    expect(editor.view.dom.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
  });

  it('gives every pasted textblock a unique block id, mirrored into the Y.Doc', async () => {
    const { editor, ydoc } = await fresh();
    paste(editor, { text: FIXTURE });
    const ids: string[] = [];
    editor.state.doc.descendants((n) => {
      if ((TEXTBLOCK_TYPES as readonly string[]).includes(n.type.name)) ids.push(String(n.attrs[BLOCK_ID_ATTR] ?? ''));
      return true;
    });
    expect(ids.length).toBeGreaterThan(20);
    expect(ids.every((id) => id.length > 4)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);

    // The Yjs body has the same structure (this is what syncs and what the server reads).
    const names: string[] = [];
    const walk = (n: Y.XmlFragment | Y.XmlElement) => {
      for (const c of n.toArray()) if (c instanceof Y.XmlElement) {
        names.push(c.nodeName);
        walk(c);
      }
    };
    walk(ydoc.getXmlFragment(Y_BODY_FIELD));
    for (const t of ['heading', 'bulletList', 'taskList', 'table', 'codeBlock', 'blockMath', 'inlineMath', 'blockquote']) expect(names).toContain(t);
  });

  it('a second paste into a populated doc keeps both and keeps ids unique', async () => {
    const { editor } = await fresh();
    paste(editor, { text: FIXTURE });
    editor.commands.focus('end');
    paste(editor, { text: FIXTURE });
    const headings = allNodes(editor.getJSON(), (n) => n.type === 'heading' && n.attrs?.level === 1);
    expect(headings.length).toBe(2);
    const ids = new Set<string>();
    let count = 0;
    editor.state.doc.descendants((n) => {
      if (n.isTextblock) {
        ids.add(String(n.attrs[BLOCK_ID_ATTR]));
        count++;
      }
      return true;
    });
    expect(ids.size).toBe(count);
  });
});

describe('markdown paste: individual constructs', () => {
  const cases: [string, string, (j: JSONContent) => void][] = [
    ['setext heading', 'Title\n=====\n\nbody', (j) => expect(findNode(j, (n) => n.type === 'heading')?.attrs?.level).toBe(1)],
    ['h4-h6', '#### four\n\n###### six', (j) => expect(allNodes(j, (n) => n.type === 'heading').map((h) => h.attrs?.level)).toEqual([4, 6])],
    ['ordered list start', '3. three\n4. four', (j) => expect(findNode(j, (n) => n.type === 'orderedList')?.attrs?.start).toBe(3)],
    ['star and plus bullets', '* a\n* b\n\n+ c', (j) => expect(allNodes(j, (n) => n.type === 'listItem').length).toBe(3)],
    ['tilde fence without language', '~~~\nplain\n~~~', (j) => {
      const c = findNode(j, (n) => n.type === 'codeBlock')!;
      expect(textOf(c)).toBe('plain');
      expect(c.attrs?.language ?? null).toBeNull();
    }],
    ['fence keeps markdown-looking text verbatim', '```md\n# not a heading\n- not a list\n```', (j) => {
      expect(findNode(j, (n) => n.type === 'heading')).toBeUndefined();
      expect(textOf(findNode(j, (n) => n.type === 'codeBlock'))).toBe('# not a heading\n- not a list');
    }],
    ['nested quote', '> outer\n>\n> > inner', (j) => expect(allNodes(j, (n) => n.type === 'blockquote').length).toBe(2)],
    ['quote containing a list', '> - one\n> - two', (j) => expect(findNode(j, (n) => n.type === 'blockquote')?.content?.[0].type).toBe('bulletList')],
    ['task with uppercase X', '- [X] done', (j) => expect(findNode(j, (n) => n.type === 'taskItem')?.attrs?.checked).toBe(true)],
    ['LaTeX \\( \\) and \\[ \\] delimiters', 'Area \\(\\pi r^2\\) here.\n\n\\[\nx^2 + y^2\n\\]', (j) => {
      expect(findNode(j, (n) => n.type === 'inlineMath')?.attrs?.latex).toBe('\\pi r^2');
      expect(findNode(j, (n) => n.type === 'blockMath')?.attrs?.latex).toBe('x^2 + y^2');
    }],
    ['one-line block math', 'Before\n\n$$a+b$$\n\nAfter', (j) => {
      expect(findNode(j, (n) => n.type === 'blockMath')?.attrs?.latex).toBe('a+b');
      expect(allNodes(j, (n) => n.type === 'paragraph' && textOf(n) !== '').map(textOf)).toEqual(['Before', 'After']);
    }],
    ['escaped dollars stay text', 'Price: \\$4 and \\$7 total.\n\n- item', (j) => {
      expect(findNode(j, (n) => n.type === 'inlineMath')).toBeUndefined();
      expect(textOf(j)).toContain('$4 and $7');
    }],
    ['underscore emphasis and bold', '__strong__ and _em_', (j) => {
      expect(findNode(j, (n) => !!n.marks?.some((m) => m.type === 'bold'))?.text).toBe('strong');
      expect(findNode(j, (n) => !!n.marks?.some((m) => m.type === 'italic'))?.text).toBe('em');
    }],
    ['autolinked url text', 'See [the docs](https://example.org/docs) and `x`.', (j) => {
      expect(findNode(j, (n) => !!n.marks?.some((m) => m.type === 'link'))?.marks?.[0].attrs?.href).toBe('https://example.org/docs');
    }],
    ['highlight ==mark==', '==important== bit and `code`', (j) => expect(findNode(j, (n) => !!n.marks?.some((m) => m.type === 'highlight'))?.text).toBe('important')],
    ['divider variants', 'a\n\n***\n\nb\n\n___\n\nc', (j) => expect(allNodes(j, (n) => n.type === 'horizontalRule').length).toBe(2)],
    ['table with inline math and code', '| f | v |\n|---|---|\n| $x^2$ | `y` |', (j) => {
      expect(findNode(j, (n) => n.type === 'tableCell' && !!findNode(n, (m) => m.type === 'inlineMath'))).toBeDefined();
    }],
    ['image inside a sentence', 'Look ![a cat](/api/assets/abc) here.\n\n- x', (j) => {
      const img = findNode(j, (n) => n.type === 'image');
      expect(img?.attrs?.src).toBe('/api/assets/abc');
      expect(img?.attrs?.alt).toBe('a cat');
    }],
    ['CRLF line endings', '# Win\r\n\r\n- a\r\n- b\r\n', (j) => {
      expect(findNode(j, (n) => n.type === 'heading')).toBeDefined();
      expect(allNodes(j, (n) => n.type === 'listItem').length).toBe(2);
    }],
    ['tab-indented nested list', '- a\n\t- b', (j) => expect(allNodes(j, (n) => n.type === 'bulletList').length).toBe(2)],
  ];
  for (const [name, md, check] of cases) {
    it(name, async () => {
      const { editor } = await fresh();
      expect(paste(editor, { text: md })).toBe(true);
      check(editor.getJSON());
    });
  }
});

describe('paste routing', () => {
  it('leaves plain prose to the normal paste', async () => {
    const { editor } = await fresh();
    const handled = paste(editor, { text: 'Just an ordinary sentence. And another one.' });
    // ProseMirror handles it itself (no markdown parse), and the text lands as a paragraph.
    expect(handled).toBe(true);
    expect(textOf(editor.getJSON())).toBe('Just an ordinary sentence. And another one.');
    expect(nodeTypes(editor.getJSON()).filter((t) => t !== 'doc' && t !== 'text')).toEqual(['paragraph']);
  });

  it('prefers structured HTML from a web page over its Markdown-looking plain text', async () => {
    const { editor } = await fresh();
    paste(editor, { text: '# Hello\n\n- a', html: '<h2>Hello</h2><ul><li><p>a</p></li></ul>' });
    const h = findNode(editor.getJSON(), (n) => n.type === 'heading');
    expect(h?.attrs?.level).toBe(2); // from the HTML, not the "#"
  });

  it('uses Markdown when the HTML is only styled spans (code editors)', async () => {
    const { editor } = await fresh();
    paste(editor, { text: '## From an editor\n\n- [ ] task', html: '<div><span style="color:red">## From an editor</span></div>' });
    expect(findNode(editor.getJSON(), (n) => n.type === 'heading')?.attrs?.level).toBe(2);
    expect(findNode(editor.getJSON(), (n) => n.type === 'taskItem')).toBeDefined();
  });

  it('pastes raw text inside a code block', async () => {
    const { editor } = await fresh();
    editor.commands.setContent({ type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] }] });
    editor.commands.setTextSelection(2);
    paste(editor, { text: '# comment\n- not a list' });
    const json = editor.getJSON();
    expect(findNode(json, (n) => n.type === 'heading')).toBeUndefined();
    expect(textOf(findNode(json, (n) => n.type === 'codeBlock'))).toContain('# comment\n- not a list');
  });

  it('inline-only Markdown flows into the current line', async () => {
    const { editor } = await fresh();
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Start: ' }] }] });
    editor.commands.focus('end');
    paste(editor, { text: 'some **bold** words' });
    const paras = allNodes(editor.getJSON(), (n) => n.type === 'paragraph');
    expect(paras.length).toBe(1);
    expect(textOf(paras[0])).toBe('Start: some bold words');
  });

  it('insertMarkdown is usable directly and reports failure on empty input', async () => {
    const { editor } = await fresh();
    expect(insertMarkdown(editor, '   ')).toBe(false);
    expect(insertMarkdown(editor, '## Hi')).toBe(true);
    expect(findNode(editor.getJSON(), (n) => n.type === 'heading')?.attrs?.level).toBe(2);
  });
});

describe('markdown helpers', () => {
  it('detects Markdown and ignores prose', () => {
    for (const md of ['# Title', '- item', '1. one\n2. two', '> quote', '```\ncode\n```', '| a | b |\n|---|---|', '- [ ] task', '$$\nx\n$$', '---', 'Some **bold** text', 'A [link](https://x.y)', 'Math $x^2$ here']) {
      expect(looksLikeMarkdown(md), md).toBe(true);
    }
    for (const prose of ['', 'Hello there.', 'It costs $5 and $10.', '1. I agree with you', 'C# is a language', 'Email me at a@b.co']) {
      expect(looksLikeMarkdown(prose), prose).toBe(false);
    }
  });

  it('normalises LaTeX delimiters but never inside fences', () => {
    expect(normalizeMarkdown('a \\(x\\) b')).toBe('a $x$ b');
    expect(normalizeMarkdown('\\[\nx\n\\]')).toBe('$$\nx\n$$');
    expect(normalizeMarkdown('```\n\\(x\\)\n```')).toBe('```\n\\(x\\)\n```');
    expect(normalizeMarkdown('a\r\nb')).toBe('a\nb');
  });

  it('recognises structured HTML', () => {
    expect(htmlHasStructure('<ul><li>a</li></ul>')).toBe(true);
    expect(htmlHasStructure('<div><span>a</span></div>')).toBe(false);
    expect(htmlHasStructure('')).toBe(false);
  });

  it('lifts block nodes out of textblocks', () => {
    const isBlock = (t: string) => t === 'figure';
    const isTextblock = (t: string) => t === 'paragraph';
    const out = liftBlocksOutOfTextblocks(
      [{ type: 'paragraph', content: [{ type: 'text', text: 'a ' }, { type: 'figure' }, { type: 'text', text: ' b' }] }],
      isBlock,
      isTextblock,
    );
    expect(out.map((n) => [n.type, textOf(n)])).toEqual([
      ['paragraph', 'a'],
      ['figure', ''],
      ['paragraph', 'b'],
    ]);
  });
});

describe('slash menu', () => {
  it('opens after "/" at a line start and filters by query', async () => {
    const { editor } = await fresh();
    editor.commands.focus('end');
    editor.commands.insertContent('/');
    expect(slashKey.getState(editor.state)?.active).toBe(true);
    editor.commands.insertContent('tab');
    const st = slashKey.getState(editor.state)!;
    expect(st.active).toBe(true);
    expect(st.query).toBe('tab');
    expect(filterSlashCommands(st.query)[0].id).toBe('table');
  });

  it('does not open inside a word or a code block', async () => {
    const { editor } = await fresh();
    editor.commands.insertContent('and/or');
    expect(slashKey.getState(editor.state)?.active).toBe(false);
    expect(matchSlash(editor.state).active).toBe(false);
    editor.commands.setContent({ type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'a ' }] }] });
    editor.commands.setTextSelection(3);
    editor.commands.insertContent('/');
    expect(slashKey.getState(editor.state)?.active).toBe(false);
  });

  it('Enter runs the highlighted command and removes the "/query"', async () => {
    const { editor } = await fresh();
    editor.commands.focus('end');
    editor.commands.insertContent('/table');
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(ev);
    const json = editor.getJSON();
    expect(findNode(json, (n) => n.type === 'table')).toBeDefined();
    expect(textOf(json)).not.toContain('/table');
    expect(slashKey.getState(editor.state)?.active).toBe(false);
  });

  it('Escape closes the menu and keeps the text', async () => {
    const { editor } = await fresh();
    editor.commands.focus('end');
    editor.commands.insertContent('/h');
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(slashKey.getState(editor.state)?.active).toBe(false);
    expect(textOf(editor.getJSON())).toBe('/h');
  });

  it('every block command inserts its node', async () => {
    const expected: Record<string, string> = {
      h1: 'heading', h2: 'heading', h3: 'heading', bullets: 'bulletList', numbers: 'orderedList', tasks: 'taskList',
      quote: 'blockquote', code: 'codeBlock', table: 'table', math: 'blockMath', 'inline-math': 'inlineMath', divider: 'horizontalRule',
    };
    for (const cmd of SLASH_COMMANDS) {
      if (!expected[cmd.id]) continue;
      const { editor } = await fresh();
      editor.commands.focus('end');
      cmd.run(editor);
      expect(nodeTypes(editor.getJSON()), cmd.id).toContain(expected[cmd.id]);
    }
  });

  it('offers table edits only inside a table, and they work', async () => {
    const { editor } = await fresh();
    expect(filterSlashCommands('row', editor).some((c) => c.id === 'row-below')).toBe(false);
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
    expect(editor.isActive('table')).toBe(true);
    const ids = filterSlashCommands('', editor).map((c) => c.id);
    expect(ids).toContain('row-below');
    expect(ids).not.toContain('table'); // no tables inside tables
    editor.commands.insertContent('/row');
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const table = findNode(editor.getJSON(), (n) => n.type === 'table')!;
    expect(table.content!.length).toBe(3);
    expect(textOf(table)).not.toContain('/row');
  });
});
