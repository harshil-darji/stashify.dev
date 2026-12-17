// OWNER: S08 readalong-client. Mod-Enter on a selection = "Look at this" (ask about the selection).
// Installed as a ProseMirror plugin at the FRONT of the plugin list so it runs before HardBreak's
// own Mod-Enter. With an empty selection the key falls through (a hard break, as usual).
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { keydownHandler } from '@tiptap/pm/keymap';
import { askAboutSelection } from '../ai/actions';

export const askShortcutKey = new PluginKey('readalongAskShortcut');

export function askShortcutPlugin(editor: Editor): Plugin {
  const handler = keydownHandler({
    'Mod-Enter': (state) => {
      if (state.selection.empty) return false;
      void askAboutSelection(editor).catch(() => undefined);
      return true;
    },
  });
  return new Plugin({ key: askShortcutKey, props: { handleKeyDown: handler } });
}

/** Install on a live editor; returns the uninstaller. */
export function installAskShortcut(editor: Editor): () => void {
  if (editor.isDestroyed) return () => undefined;
  try {
    if (askShortcutKey.get(editor.state)) return () => undefined;
    editor.registerPlugin(askShortcutPlugin(editor), (p, plugins) => [p, ...plugins]);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      if (!editor.isDestroyed) editor.unregisterPlugin(askShortcutKey);
    } catch {
      /* editor already gone */
    }
  };
}
