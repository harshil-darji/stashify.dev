// @vitest-environment jsdom
// Links in the note: what may become a link, and what a click does (plain click edits,
// Cmd/Ctrl-click or a middle click opens a new tab, unsafe targets never open).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { makeEditor, paste } from '../../web/src/editor/testHarness';
import { MOD_HELD_CLASS, isAllowedLinkTarget, linkClickKey } from '../../web/src/editor/extensions/links';

const editors: Editor[] = [];
afterEach(() => {
  for (const e of editors.splice(0)) e.destroy();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function noteWithLink(href: string): Promise<Editor> {
  const { editor } = await makeEditor({
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'Read ' },
        { type: 'text', text: 'the tables', marks: [{ type: 'link', attrs: { href } }] },
        { type: 'text', text: ' first.' },
      ] }],
    },
  });
  editors.push(editor);
  return editor;
}

/** Run the plugin's click handler the way ProseMirror does after a mouseup on `target`. */
function click(editor: Editor, target: Element, init: MouseEventInit = {}): boolean {
  const plugin = linkClickKey.get(editor.state)!;
  const ev = new MouseEvent('click', { button: 0, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(ev, 'target', { value: target });
  return !!plugin.props.handleClick?.call(plugin, editor.view, 1, ev);
}

describe('what may become a link', () => {
  it('allows http, https, mailto and bare domains; refuses scripts, data and relative paths', () => {
    for (const ok of ['https://example.org', 'http://example.org/a', 'mailto:a@example.org', 'example.org/path', 'www.example.org']) {
      expect(isAllowedLinkTarget(ok), ok).toBe(true);
    }
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '/settings', '#x', '', null]) {
      expect(isAllowedLinkTarget(bad), String(bad)).toBe(false);
    }
  });

  it('renders a safe link for a new tab, and strips an unsafe one', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const a = editor.view.dom.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.org/tables');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.getAttribute('rel')).toContain('noreferrer');
    const bad = await noteWithLink('javascript:alert(1)');
    expect(bad.view.dom.querySelector('a')?.getAttribute('href') ?? '').toBe('');
  });

  it('refuses to set a script link', async () => {
    const editor = await noteWithLink('https://example.org');
    editor.commands.setTextSelection({ from: 2, to: 4 });
    expect(editor.commands.setLink({ href: 'javascript:alert(1)' })).toBe(false);
  });

  it('turns pasted Markdown links and bare URLs into links', async () => {
    const { editor } = await makeEditor();
    editors.push(editor);
    editor.commands.focus('end');
    paste(editor, { text: 'See [the map](https://example.org/map) and https://example.org/raw ok' });
    const hrefs = [...editor.view.dom.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['https://example.org/map', 'https://example.org/raw']);
  });
});

describe('clicking a link in the note', () => {
  it('a plain click is left to the editor (the caret goes there) and opens nothing', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(click(editor, editor.view.dom.querySelector('a')!)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('Cmd-click and Ctrl-click open a new tab without an opener', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const a = editor.view.dom.querySelector('a')!;
    expect(click(editor, a, { ctrlKey: true })).toBe(true);
    expect(click(editor, a.firstChild!.parentElement!, { metaKey: true })).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith('https://example.org/tables', '_blank', 'noopener,noreferrer');
  });

  it('a click in a read-only note opens the link', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    editor.setEditable(false);
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(click(editor, editor.view.dom.querySelector('a')!)).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.org/tables', '_blank', 'noopener,noreferrer');
  });

  it('never opens an unsafe target, even with Cmd/Ctrl held', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const a = editor.view.dom.querySelector('a')!;
    a.setAttribute('href', 'javascript:alert(1)'); // as if the DOM had been tampered with
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(click(editor, a, { ctrlKey: true })).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it('the browser never follows a link in the note by itself', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    editor.view.dom.querySelector('a')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('a middle click opens the link', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const ev = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
    editor.view.dom.querySelector('a')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.org/tables', '_blank', 'noopener,noreferrer');
  });

  it('holding Cmd/Ctrl marks the editor so links show a pointer', async () => {
    const editor = await noteWithLink('https://example.org/tables');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
    expect(editor.view.dom.classList.contains(MOD_HELD_CLASS)).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', ctrlKey: false }));
    expect(editor.view.dom.classList.contains(MOD_HELD_CLASS)).toBe(false);
  });
});
