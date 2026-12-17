// OWNER: S06 editor. Test-only helpers (imported by tests/web/*.test.ts, never by the app) (headless Tiptap on a real Y.Doc).
import { Editor, type JSONContent } from '@tiptap/core';
import * as Y from 'yjs';
import { buildExtensions } from './extensions';

/** jsdom has no layout: give ranges and text nodes empty rects so scrolling code doesn't throw. */
function polyfillLayout(): void {
  const empty = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  const list = () => Object.assign([] as DOMRect[], { item: () => null }) as unknown as DOMRectList;
  if (typeof Range !== 'undefined') {
    if (!Range.prototype.getClientRects) Range.prototype.getClientRects = list;
    if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = empty;
  }
  const textProto = Text.prototype as unknown as { getClientRects?: () => DOMRectList; getBoundingClientRect?: () => DOMRect };
  if (!textProto.getClientRects) textProto.getClientRects = list;
  if (!textProto.getBoundingClientRect) textProto.getBoundingClientRect = empty;
  if (!document.elementFromPoint) document.elementFromPoint = () => null;
}

export async function makeEditor(opts: { ydoc?: Y.Doc; content?: JSONContent } = {}): Promise<{ editor: Editor; ydoc: Y.Doc }> {
  polyfillLayout();
  const ydoc = opts.ydoc ?? new Y.Doc();
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: buildExtensions({ noteId: 'note-test', ydoc }) });
  // Collaboration renders the Y state on the next tick; let it settle before editing.
  await new Promise((r) => setTimeout(r, 5));
  if (opts.content) editor.commands.setContent(opts.content);
  return { editor, ydoc };
}

/** Fire a real paste event at the editor (goes through ProseMirror's handlePaste chain). */
export function paste(editor: Editor, data: { text?: string; html?: string; files?: File[] }): boolean {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  const files = data.files ?? [];
  const types = [...(data.text != null ? ['text/plain'] : []), ...(data.html ? ['text/html'] : []), ...(files.length ? ['Files'] : [])];
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      types,
      files: Object.assign([...files], { item: (i: number) => files[i] ?? null }),
      items: [],
      getData: (t: string) => (t === 'text/plain' ? (data.text ?? '') : t === 'text/html' ? (data.html ?? '') : ''),
    },
  });
  editor.view.dom.dispatchEvent(ev);
  return ev.defaultPrevented;
}

/** Collect node type names in document order (depth-first). */
export function nodeTypes(json: JSONContent): string[] {
  const out: string[] = [];
  const walk = (n: JSONContent) => {
    if (n.type) out.push(n.type);
    n.content?.forEach(walk);
  };
  walk(json);
  return out;
}

/** First node (depth-first) matching a predicate. */
export function findNode(json: JSONContent, pred: (n: JSONContent) => boolean): JSONContent | undefined {
  if (pred(json)) return json;
  for (const c of json.content ?? []) {
    const hit = findNode(c, pred);
    if (hit) return hit;
  }
  return undefined;
}

export function allNodes(json: JSONContent, pred: (n: JSONContent) => boolean): JSONContent[] {
  const out: JSONContent[] = [];
  const walk = (n: JSONContent) => {
    if (pred(n)) out.push(n);
    n.content?.forEach(walk);
  };
  walk(json);
  return out;
}

/** Plain text of a JSON node (text nodes only). */
export function textOf(n: JSONContent | undefined): string {
  if (!n) return '';
  if (n.type === 'text') return n.text ?? '';
  return (n.content ?? []).map(textOf).join('');
}
