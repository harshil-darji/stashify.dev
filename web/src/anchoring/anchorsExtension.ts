// OWNER: S07 anchoring-margin. ProseMirror plugin that decorates every anchored quote with a
// dotted underline (class "anchor"), the active one with a wash ("anchor is-active"), and
// recomputes noteSession.anchors/detached after each doc change (rAF-throttled).
import { Extension } from '@tiptap/core';

export function anchorsExtension() {
  return Extension.create({ name: 'anchors' }); // TODO(S07)
}
