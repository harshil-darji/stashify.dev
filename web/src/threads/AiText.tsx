// OWNER: S09 threads-ui. Frozen export used by S11 chat and S16 share page.
// Renders AI text in the serif voice: safe Markdown subset (paragraphs, emphasis, code, lists,
// links with rel=noopener), [n] citations linked to sources, a streaming caret.
import type { Source } from '../../../shared/types';

export function AiText(_props: { text: string; sources?: Source[]; streaming?: boolean }) {
  return null; // TODO(S09)
}
