// OWNER: S16 share-export. Frozen exports used by S10 and S15 (account menu export).
import type { Editor } from '@tiptap/react';

export interface ExportOptions { title: string; withThoughts?: boolean; justMyWords?: boolean }

export function exportMarkdown(_editor: Editor, _o: ExportOptions): string {
  return ''; // TODO(S16)
}
export function exportHtml(_editor: Editor, _o: ExportOptions): string {
  return ''; // TODO(S16)
}
/** Opens a print-styled window/iframe; the user saves as PDF from the print dialog. */
export function printPdf(_editor: Editor, _o: ExportOptions): void {
  // TODO(S16)
}
export function downloadText(_filename: string, _mime: string, _text: string): void {
  // TODO(S16)
}
