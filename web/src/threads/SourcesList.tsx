// OWNER: S09 threads-ui. The numbered sources under an AI message ([n] in the text points here).
import { useId } from 'react';
import type { Source } from '../../../shared/types';
import { hostOf, safeHref } from './markdown';

export function SourcesList({ sources }: { sources: Source[] }) {
  const labelId = useId();
  if (!sources.length) return null;
  const sorted = [...sources].sort((a, b) => a.n - b.n);
  return (
    <div className="thread-sources" data-testid="thread-sources">
      <p className="thread-sources-label" id={labelId}>
        Sources
      </p>
      <ol aria-labelledby={labelId}>
        {sorted.map((s) => {
          const href = safeHref(s.url);
          const host = href ? hostOf(href) : '';
          const title = s.title?.trim() || host || 'Untitled source';
          return (
            <li key={`${s.n}-${s.url}`} value={s.n}>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" title={s.snippet || undefined}>
                  {title}
                </a>
              ) : (
                <span>{title}</span>
              )}
              {host && host !== title && <span className="thread-source-host"> · {host}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
