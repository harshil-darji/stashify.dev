// OWNER: S17 web-images. Image node + paste/drop handler: uploads to /api/assets, inserts
// <img src="/api/assets/:id" data-asset-id>, placeholder while uploading, max 8 MB.
import { Extension } from '@tiptap/core';

export function imageExtension(_opts: { noteId: string }) {
  return Extension.create({ name: 'imagePaste' }); // TODO(S17)
}

/** Asset ids of images inside a block range (sent as imageIds with AI calls). Frozen. */
export function imageIdsNear(_html: string): string[] {
  return []; // TODO(S17)
}
