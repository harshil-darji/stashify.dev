// OWNER: S06 editor. REGISTRY of Tiptap extensions. Other slices own their extension files
// and S06 imports them here (anchors: S07, images: S17). Keep the call signatures below.
import type { AnyExtension } from '@tiptap/core';
import type { YDoc } from '../../sync/noteDoc';
import { anchorsExtension } from '../../anchoring/anchorsExtension';
import { imageExtension } from '../../images/imageExtension';

export interface ExtensionOptions {
  noteId: string;
  ydoc: YDoc;
  placeholder?: string;
}

export function buildExtensions(opts: ExtensionOptions): AnyExtension[] {
  // TODO(S06): StarterKit (undoRedo: false), Collaboration, UniqueID(blockId on TEXTBLOCK_TYPES),
  // Placeholder, Markdown (paste), Table*, TaskList/TaskItem, Mathematics, CodeBlockLowlight,
  // Highlight, TextStyle+Color, Typography, Link, slash menu.
  return [anchorsExtension(), imageExtension({ noteId: opts.noteId })];
}
