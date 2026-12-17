// OWNER: S19 app-shell. Composes one note: header, title, editor, margin, chat, save status.
// Owns the noteSession lifecycle (reset on noteId change, load meta + thoughts, open NoteDoc).
export interface NotePageProps {
  noteId: string;
  focusThoughtId?: string;
}

export function NotePage(_props: NotePageProps) {
  return null; // TODO(S19)
}
