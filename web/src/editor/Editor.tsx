// OWNER: S06 editor. The writing surface (Tiptap + Collaboration on the note's Y.Doc).
// Publishes the editor instance to noteSession.editor. Renders SelectionToolbar.
import type { YDoc } from '../sync/noteDoc';

export interface EditorProps {
  noteId: string;
  ydoc: YDoc;
  editable?: boolean;
  placeholder?: string;
}

export function NoteEditor(_props: EditorProps) {
  return null; // TODO(S06)
}
