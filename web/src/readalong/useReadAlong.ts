// OWNER: S08 readalong-client. Hook mounted by NotePage while a note is open.
// See PLAN.md "Read-along client algorithm". The loop itself lives in ./engine.ts.
import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';
import type { NoteMeta } from '../../../shared/types';
import { ReadAlongEngine } from './engine';
import { installAskShortcut } from './askShortcut';
import { setCurrentEngine } from './store';

export function useReadAlong(editor: Editor | null, meta: NoteMeta | null): void {
  const engineRef = useRef<ReadAlongEngine | null>(null);
  const metaRef = useRef<NoteMeta | null>(meta);
  metaRef.current = meta;
  const noteId = meta?.id ?? null;

  useEffect(() => {
    const m = metaRef.current;
    if (!editor || editor.isDestroyed || !noteId || !m) return;
    let engine: ReadAlongEngine;
    try {
      engine = new ReadAlongEngine(editor, m);
    } catch {
      return; // reading along is a nicety; the editor keeps working without it
    }
    engineRef.current = engine;
    setCurrentEngine(engine);
    const uninstall = installAskShortcut(editor);
    return () => {
      uninstall();
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
      setCurrentEngine(null);
    };
  }, [editor, noteId]);

  useEffect(() => {
    if (meta) engineRef.current?.setMeta(meta);
  }, [meta]);
}
