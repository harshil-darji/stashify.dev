// OWNER: S17 web-images. Image node + paste/drop handler: uploads to /api/assets, inserts
// <img src="/api/assets/:id" data-asset-id>, placeholder while uploading, max 8 MB.
//
// - The node is the stock Tiptap image, inline (shared/doc.ts LEAF_TEXT treats `image` as an
//   inline leaf with no text), plus an `assetId` attribute. Only our own asset URLs render a
//   `src`: pasted HTML with remote images never makes the page fetch a third-party URL.
// - Paste and drop of image files upload them; a decoration (not document content, so it never
//   syncs to other tabs) holds the spot while the upload runs, then the image is inserted there.
// - Commands for S06's slash menu: `insertImageFiles(files, pos?)` and `pickImage()`.
import { Extension, type Editor } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { api, ApiError } from '../lib/api';
import type { AssetResponse } from '../../../shared/api';
import { assetIdFromSrc, assetUrl, imageIdsNear as idsNear } from './imageIds';
import './images.css';

export { assetUrl, assetIdFromSrc } from './imageIds';

/** Client-side limits (the server enforces its own). */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
/** How long a failed-upload notice stays in the text. */
export const UPLOAD_ERROR_MS = 5000;

export type Uploader = (file: Blob, noteId: string | null) => Promise<AssetResponse>;

export interface ImageExtensionOptions {
  noteId: string;
  /** Public share token: rendered images then load through ?share=<token> (read-only pages). */
  shareToken?: string | null;
  /** Injected for tests; defaults to api.uploadAsset. */
  upload?: Uploader;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    imagePaste: {
      /** Upload image files and insert them at `pos` (default: the selection). */
      insertImageFiles: (files: File[] | FileList, pos?: number) => ReturnType;
      /** Open the file picker and insert the chosen images at the selection. */
      pickImage: () => ReturnType;
    };
  }
}

type UploadMeta =
  | { add: { id: string; pos: number } }
  | { remove: string }
  | { error: { id: string; pos: number; message: string } };

export const imageUploadKey = new PluginKey<DecorationSet>('imageUploads');

let seq = 0;
const nextId = () => `up-${Date.now().toString(36)}-${(seq += 1)}`;

function placeholderWidget(): HTMLElement {
  const el = document.createElement('span');
  el.className = 'img-uploading';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('contenteditable', 'false');
  el.setAttribute('data-testid', 'image-uploading');
  const dot = document.createElement('span');
  dot.className = 'img-uploading-dot';
  dot.setAttribute('aria-hidden', 'true');
  el.append(dot, document.createTextNode('Adding image…'));
  return el;
}

function errorWidget(message: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'img-upload-error';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('contenteditable', 'false');
  el.setAttribute('data-testid', 'image-upload-error');
  el.textContent = message;
  return el;
}

function findUpload(state: EditorState, id: string): Decoration | null {
  const set = imageUploadKey.getState(state);
  if (!set) return null;
  const found = set.find(undefined, undefined, (spec) => spec.uploadId === id);
  return found[0] ?? null;
}

/** Image files in a clipboard or drag payload (in order). */
export function imageFilesFrom(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<File>();
  const add = (f: File | null) => {
    if (f && f.type.startsWith('image/') && !seen.has(f)) { seen.add(f); out.push(f); }
  };
  for (const f of Array.from(data.files ?? [])) add(f);
  if (out.length === 0 && data.items) {
    for (const item of Array.from(data.items)) if (item.kind === 'file') add(item.getAsFile());
  }
  return out;
}

/** Why a file can't be added, or null when it can (client-side check before uploading). */
export function rejectReason(file: Blob): string | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) return 'Only PNG, JPEG, GIF and WebP images can be added.';
  if (file.size > MAX_IMAGE_BYTES) return 'Images can be up to 8 MB.';
  if (file.size === 0) return 'That image was empty.';
  return null;
}

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 413 || err.status === 415) return err.message;
    if (err.status === 404) return 'This note is no longer available.';
    if (err.status === 429) return 'Too many images at once. Try again in a minute.';
    if (err.status === 401) return 'Sign in again to add images.';
  }
  return "Couldn't upload the image. Check your connection and try again.";
}

/** Upload each file and insert it at `pos` (mapped through edits made meanwhile). */
export function uploadAndInsert(editor: Editor, files: File[], pos: number, o: { noteId: string | null; upload: Uploader }): void {
  const view = editor.view;
  for (const file of files) {
    const id = nextId();
    const reason = rejectReason(file);
    if (reason) {
      showError(view, id, pos, reason);
      continue;
    }
    view.dispatch(view.state.tr.setMeta(imageUploadKey, { add: { id, pos } } satisfies UploadMeta));
    o.upload(file, o.noteId).then(
      ({ asset }) => {
        if (editor.isDestroyed) return;
        const deco = findUpload(editor.state, id);
        if (!deco) return; // the spot was deleted while uploading
        const at = deco.from;
        editor.view.dispatch(editor.state.tr.setMeta(imageUploadKey, { remove: id } satisfies UploadMeta));
        editor.chain().insertContentAt(at, { type: 'image', attrs: { src: assetUrl(asset.id), assetId: asset.id } }).run();
      },
      (err: unknown) => {
        if (editor.isDestroyed) return;
        const deco = findUpload(editor.state, id);
        editor.view.dispatch(editor.state.tr.setMeta(imageUploadKey, { remove: id } satisfies UploadMeta));
        showError(editor.view, id, deco?.from ?? Math.min(pos, editor.state.doc.content.size), messageFor(err));
      },
    );
  }
}

function showError(view: EditorView, id: string, pos: number, message: string): void {
  view.dispatch(view.state.tr.setMeta(imageUploadKey, { error: { id, pos, message } } satisfies UploadMeta));
  setTimeout(() => {
    if (view.isDestroyed) return;
    view.dispatch(view.state.tr.setMeta(imageUploadKey, { remove: id } satisfies UploadMeta));
  }, UPLOAD_ERROR_MS);
}

function uploadPlugin(getEditor: () => Editor, o: { noteId: string | null; upload: Uploader }): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: imageUploadKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr: Transaction, set: DecorationSet): DecorationSet {
        let next = set.map(tr.mapping, tr.doc);
        const meta = tr.getMeta(imageUploadKey) as UploadMeta | undefined;
        if (!meta) return next;
        const clamp = (p: number) => Math.max(0, Math.min(p, tr.doc.content.size));
        if ('add' in meta) {
          const d = Decoration.widget(clamp(meta.add.pos), placeholderWidget, { uploadId: meta.add.id, side: -1 });
          next = next.add(tr.doc, [d]);
        } else if ('error' in meta) {
          const d = Decoration.widget(clamp(meta.error.pos), () => errorWidget(meta.error.message), { uploadId: meta.error.id, side: -1 });
          next = next.add(tr.doc, [d]);
        } else if ('remove' in meta) {
          next = next.remove(next.find(undefined, undefined, (spec) => spec.uploadId === meta.remove));
        }
        return next;
      },
    },
    props: {
      decorations(state) {
        return imageUploadKey.getState(state);
      },
      handlePaste(view, event) {
        const files = imageFilesFrom(event.clipboardData);
        if (files.length === 0) return false;
        // Rich copies (documents, spreadsheets) also carry an image rendering: keep their text.
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (text.trim()) return false;
        event.preventDefault();
        let { from } = view.state.selection;
        if (!view.state.selection.empty) {
          view.dispatch(view.state.tr.deleteSelection());
          from = view.state.selection.from;
        }
        uploadAndInsert(getEditor(), files, from, o);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        const files = imageFilesFrom(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        uploadAndInsert(getEditor(), files, at ? at.pos : view.state.selection.from, o);
        return true;
      },
    },
  });
}

/** The image node: inline, with `assetId`; renders `src` only for our own asset route. */
export function assetImageNode(shareToken: string | null = null) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        assetId: {
          default: null,
          parseHTML: (el: HTMLElement) => el.getAttribute('data-asset-id') || assetIdFromSrc(el.getAttribute('src')),
          renderHTML: () => ({}),
        },
      };
    },
    parseHTML() {
      // Only images that already live in our asset store; anything else is dropped on paste.
      return [{
        tag: 'img[src]',
        getAttrs: (el: HTMLElement) => (assetIdFromSrc(el.getAttribute('src')) ? null : false),
      }];
    },
    renderHTML({ node }) {
      const id: string | null = (node.attrs.assetId as string | null) ?? assetIdFromSrc(node.attrs.src as string | null);
      const attrs: Record<string, string> = { class: 'img-asset', loading: 'lazy', decoding: 'async', draggable: 'true' };
      if (id) {
        attrs.src = shareToken ? `${assetUrl(id)}?share=${encodeURIComponent(shareToken)}` : assetUrl(id);
        attrs['data-asset-id'] = id;
      } else {
        attrs['data-missing'] = 'true';
      }
      attrs.alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
      if (typeof node.attrs.title === 'string' && node.attrs.title) attrs.title = node.attrs.title;
      if (node.attrs.width) attrs.width = String(node.attrs.width);
      if (node.attrs.height) attrs.height = String(node.attrs.height);
      return ['img', attrs];
    },
  }).configure({ inline: true, allowBase64: false });
}

export function imageExtension(opts: ImageExtensionOptions) {
  const noteId = opts.noteId || null;
  const upload: Uploader = opts.upload ?? ((file, id) => api.uploadAsset(file, id));
  return Extension.create({
    name: 'imagePaste',
    addExtensions() {
      return [assetImageNode(opts.shareToken ?? null)];
    },
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [uploadPlugin(() => editor, { noteId, upload })];
    },
    addCommands() {
      return {
        insertImageFiles: (files: File[] | FileList, pos?: number) => ({ editor }) => {
          const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
          if (list.length === 0) return false;
          uploadAndInsert(editor, list, pos ?? editor.state.selection.from, { noteId, upload });
          return true;
        },
        pickImage: () => ({ editor }) => {
          if (typeof document === 'undefined') return false;
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = ACCEPTED_IMAGE_TYPES.join(',');
          input.multiple = true;
          input.addEventListener('change', () => {
            if (input.files?.length && !editor.isDestroyed) editor.commands.insertImageFiles(input.files);
          }, { once: true });
          input.click();
          return true;
        },
      };
    },
  });
}

/** Asset ids of images inside a block range (sent as imageIds with AI calls). Frozen. */
export function imageIdsNear(html: string): string[] {
  return idsNear(html);
}
