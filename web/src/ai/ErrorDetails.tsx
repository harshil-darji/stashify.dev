// A small "Details" link next to a friendly AI failure line ("The model had trouble answering")
// that opens a compact popover anchored to it: which engine and model, the HTTP status, a short
// sanitized message, a one-line fix where the cause is known, and "Copy details". The server
// builds the detail (server/ai/errorDetail.ts); this only shows it.
// Keyboard: the link is a normal button; the popover takes focus when it opens, Escape closes
// it and returns focus to the link, and a click outside or Tab out of it closes it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { AI_ERROR_TITLES, engineLine, formatErrorDetail, type AiErrorDetail } from '../../../shared/aiError';
import { copyText } from '../threads/actions';
import './errorDetails.css';

export interface ErrorDetailsProps {
  detail: AiErrorDetail;
  /** Prefix for data-testid on the link and the popover. */
  testId?: string;
  /** Preferred side; the popover flips when there is no room. */
  placement?: 'top' | 'bottom';
}

export function ErrorDetails({ detail, testId = 'error-details', placement = 'top' }: ErrorDetailsProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const titleId = `${id}-title`;

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setCopied(null);
    if (refocus) btn.current?.focus();
  }, []);

  // Anchor to the line that holds the link (the friendly message and the link together), so the
  // popover sits beside the message instead of covering it, and stays on screen (fixed, so a
  // scrolling panel can't clip it).
  useLayoutEffect(() => {
    const ref = btn.current;
    const el = pop.current;
    if (!open || !ref || !el) return;
    const line = {
      contextElement: ref,
      getBoundingClientRect: () => {
        const a = ref.getBoundingClientRect();
        const b = ref.closest('.errd')?.parentElement?.getBoundingClientRect() ?? a;
        const left = Math.min(a.left, b.left);
        const top = Math.min(a.top, b.top);
        const right = Math.max(a.right, b.right);
        const bottom = Math.max(a.bottom, b.bottom);
        return { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top };
      },
    };
    const update = () => {
      void computePosition(line, el, {
        strategy: 'fixed',
        placement: placement === 'top' ? 'top-start' : 'bottom-start',
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        el.style.left = `${Math.round(x)}px`;
        el.style.top = `${Math.round(y)}px`;
        el.dataset.placed = 'true';
      });
    };
    return autoUpdate(ref, el, update);
  }, [open, placement]);

  // Focus the popover when it opens, so Escape and Tab work from the keyboard straight away.
  useEffect(() => {
    if (open) pop.current?.focus();
  }, [open]);

  // A click outside closes without stealing focus.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || btn.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);

  // A new failure replaces the old one: start closed.
  useEffect(() => {
    setOpen(false);
    setCopied(null);
  }, [detail]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the shell's Esc handler must not also close the panel
      close(true);
    }
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && (pop.current?.contains(next) || btn.current?.contains(next))) return;
    if (next) close(false); // Tab (or a click) moved focus elsewhere
  };

  const copy = async () => {
    setCopied((await copyText(formatErrorDetail(detail))) ? 'yes' : 'no');
  };

  return (
    <span className="errd">
      <button
        ref={btn}
        type="button"
        className="errd-link"
        data-testid={`${testId}-link`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
          <path d="M6 5.4v3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="6" cy="3.6" r="0.75" fill="currentColor" />
        </svg>
        Details
      </button>
      {open && (
        <div
          ref={pop}
          id={id}
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="errd-pop"
          data-testid={testId}
          data-code={detail.code}
          onKeyDown={onKey}
          onBlur={onBlur}
        >
          <div className="errd-head">
            <p className="errd-title" id={titleId}>{AI_ERROR_TITLES[detail.code] ?? 'Error'}</p>
            <button type="button" className="errd-close" aria-label="Close details" onClick={() => close(true)}>
              <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <dl className="errd-fields">
            <dt>Engine</dt>
            <dd data-testid={`${testId}-engine`}>{engineLine(detail)}</dd>
            {detail.status !== undefined && (
              <>
                <dt>Status</dt>
                <dd data-testid={`${testId}-status`}>{detail.status}</dd>
              </>
            )}
            <dt>Error</dt>
            <dd data-testid={`${testId}-message`}>{detail.message}</dd>
          </dl>
          {detail.hint && (
            <p className="errd-hint" data-testid={`${testId}-hint`}>
              <span className="errd-hint-label">Fix: </span>
              {detail.hint}
            </p>
          )}
          {detail.debug && (
            <pre className="errd-debug" data-testid={`${testId}-debug`} aria-label="Server details (only you see these)">{detail.debug}</pre>
          )}
          <div className="errd-actions">
            <button type="button" className="errd-copy" data-testid={`${testId}-copy`} onClick={() => void copy()}>
              Copy details
            </button>
            {copied && (
              <span className="errd-copied" role="status">
                {copied === 'yes' ? 'Copied' : 'Could not copy'}
              </span>
            )}
          </div>
        </div>
      )}
    </span>
  );
}
