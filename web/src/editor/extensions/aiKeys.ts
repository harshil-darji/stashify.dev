// OWNER: S06 editor. Keyboard entry to the AI actions: Mod-Enter asks about the selection.
// Never blocks writing: with no selection, or when AI is off, the key does nothing special.
import { Extension, type Editor } from '@tiptap/core';
import { askAboutSelection } from '../../ai/actions';
import { sessionStore } from '../../state/session';

/** AI actions are available unless the server said they are off. */
export function aiEnabled(): boolean {
  return sessionStore.get().ai?.enabled !== false;
}

/** True when the selection holds some real text (not only whitespace or a node). */
export function hasTextSelection(editor: Editor): boolean {
  const { from, to, empty } = editor.state.selection;
  if (empty) return false;
  return editor.state.doc.textBetween(from, to, ' ', ' ').trim().length > 0;
}

export function aiKeysExtension() {
  return Extension.create({
    name: 'aiKeys',
    addKeyboardShortcuts() {
      return {
        'Mod-Enter': ({ editor }) => {
          if (!hasTextSelection(editor) || !aiEnabled()) return false;
          void askAboutSelection(editor as unknown as Parameters<typeof askAboutSelection>[0]);
          return true;
        },
      };
    },
  });
}
