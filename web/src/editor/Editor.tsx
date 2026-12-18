// OWNER: S06 editor. The writing surface (Tiptap + Collaboration on the note's Y.Doc).
// Publishes the editor instance to noteSession.editor. Renders SelectionToolbar and LinkPopover.
import { useEffect } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import 'katex/dist/katex.min.css';
import './editor.css';
import type { YDoc } from '../sync/noteDoc';
import { noteSession } from '../state/noteSession';
import { buildExtensions } from './extensions';
import { SelectionToolbar } from './SelectionToolbar';
import { SlashMenu } from './SlashMenu';
import { MathEditor } from './MathEditor';
import { PageWidthHandles } from './PageWidthHandles';
import { LinkPopover } from './LinkPopover';

export interface EditorProps {
  noteId: string;
  ydoc: YDoc;
  editable?: boolean;
  placeholder?: string;
  /** Show the page-width grips at the column edges (default true). */
  widthHandles?: boolean;
}

export function NoteEditor({ noteId, ydoc, editable = true, placeholder, widthHandles = true }: EditorProps) {
  const editor = useEditor(
    {
      extensions: buildExtensions({ noteId, ydoc, placeholder }),
      editable,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: 'ed-prose',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Note',
          spellcheck: 'true',
          autocapitalize: 'sentences',
          translate: 'no',
        },
      },
    },
    [noteId, ydoc],
  );

  useEffect(() => {
    if (!editor) return;
    noteSession.patch({ editor });
    return () => {
      if (noteSession.get().editor === editor) noteSession.patch({ editor: null });
    };
  }, [editor]);

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  return (
    <div className="ed-root" data-testid="editor" data-editable={editable ? 'true' : 'false'}>
      {widthHandles && editable && <PageWidthHandles />}
      <EditorContent editor={editor} className="ed-content" />
      {editor && <LinkPopover editor={editor} />}
      {editor && editable && (
        <>
          <SelectionToolbar editor={editor} />
          <SlashMenu editor={editor} />
          <MathEditor editor={editor} />
        </>
      )}
    </div>
  );
}
