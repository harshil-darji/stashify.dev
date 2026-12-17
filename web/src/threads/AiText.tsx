// OWNER: S09 threads-ui. Frozen export used by S11 chat and S16 share page.
// Renders AI text in the serif voice: safe Markdown subset (paragraphs, emphasis, code, lists,
// links with rel=noopener), [n] citations linked to sources, a streaming caret.
// Everything is built from React elements (see ./markdown.tsx); model text never reaches innerHTML.
import { useMemo } from 'react';
import type { Source } from '../../../shared/types';
import { renderAiMarkdown, type InkMode } from './markdown';
import './threads.css';

export interface AiTextProps {
  text: string;
  sources?: Source[];
  streaming?: boolean;
  /**
   * Optional (added by S09): how new words "ink in". 'stagger' = word by word for text that
   * arrived whole; 'flow' = each word as it streams in; 'none' (default) = no animation.
   * When `streaming` is set and this is omitted, 'flow' is used.
   */
  inkIn?: InkMode;
  /** Optional extra class on the root. */
  className?: string;
}

const NO_SOURCES: Source[] = [];

export function AiText({ text, sources = NO_SOURCES, streaming = false, inkIn, className }: AiTextProps) {
  const ink: InkMode = inkIn ?? (streaming ? 'flow' : 'none');
  const nodes = useMemo(() => renderAiMarkdown(text ?? '', sources, ink), [text, sources, ink]);
  return (
    <div
      className={`ai-text${streaming ? ' is-streaming' : ''}${className ? ` ${className}` : ''}`}
      data-testid="ai-text"
      aria-busy={streaming || undefined}
    >
      {nodes}
      {streaming && nodes.length === 0 && <span className="ai-caret" aria-hidden="true" />}
    </div>
  );
}
