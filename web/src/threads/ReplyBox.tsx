// OWNER: S09 threads-ui. The reply box: Enter sends, Shift+Enter adds a line, grows with the text.
import { forwardRef, useId, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import { Icon } from './icons';

export interface ReplyBoxProps {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  sending: boolean;
  /** Why replies can't be sent right now (AI off or over its limit), or null. */
  pausedReason: string | null;
}

export const ReplyBox = forwardRef<HTMLTextAreaElement, ReplyBoxProps>(function ReplyBox(
  { value, onChange, onSend, sending, pausedReason },
  fwd,
) {
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const hintId = useId();
  const inputId = useId();
  const canSend = !!value.trim() && !sending && !pausedReason;

  useLayoutEffect(() => {
    const ta = inner.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  }, [value]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (canSend) onSend();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <form className="thread-reply" onSubmit={submit}>
      <label htmlFor={inputId} className="thread-sr">
        Reply to this note
      </label>
      <textarea
        id={inputId}
        ref={(el) => {
          inner.current = el;
          if (typeof fwd === 'function') fwd(el);
          else if (fwd) fwd.current = el;
        }}
        data-testid="thread-reply"
        className="thread-reply-input"
        rows={1}
        placeholder="Reply…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        aria-describedby={pausedReason ? hintId : undefined}
      />
      <button
        type="submit"
        className="thread-btn thread-reply-send"
        data-testid="thread-reply-send"
        aria-label="Send reply"
        title="Send (Enter)"
        disabled={!canSend}
      >
        <Icon name="send" />
      </button>
      {pausedReason && (
        <p className="thread-hint" id={hintId}>
          {pausedReason}
        </p>
      )}
    </form>
  );
});
