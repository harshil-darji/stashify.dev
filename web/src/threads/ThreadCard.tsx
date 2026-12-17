// OWNER: S09 threads-ui. One thread: AI messages in serif (AiText), user replies in sans,
// diagrams (DiagramView), reply box, Resolve / Dismiss / Pin, overflow menu (copy, read aloud,
// make a note, full screen). Clicking activates (noteSession.activeThoughtId).
import type { Thought } from '../../../shared/types';

export interface ThreadCardProps {
  thought: Thought;
  active: boolean;
  variant: 'margin' | 'inline' | 'popover' | 'share';
  side?: 'left' | 'right';
  readOnly?: boolean;
}

export function ThreadCard(_props: ThreadCardProps) {
  return null; // TODO(S09)
}
