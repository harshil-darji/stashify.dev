// OWNER: S09 threads-ui. One thread: AI messages in serif (AiText), user replies in sans,
// diagrams (DiagramView), reply box, Resolve / Dismiss / Pin, overflow menu (copy, read aloud,
// make a note, full screen). Clicking activates (noteSession.activeThoughtId).
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Thought, ThoughtMessage } from '../../../shared/types';
import { useStore } from '../lib/store';
import { sessionStore } from '../state/session';
import { noteSession, setActiveThought } from '../state/noteSession';
import { replyInThread } from '../ai/actions';
import { speakText, stopSpeaking } from '../voice/speak';
import { DiagramView } from '../diagrams/DiagramView';
import { AiText } from './AiText';
import { SourcesList } from './SourcesList';
import { ReplyBox } from './ReplyBox';
import { OverflowMenu, type MenuItem, type OverflowMenuHandle } from './OverflowMenu';
import { Icon } from './icons';
import { useStreamingIds } from './streaming';
import { linkifyPlain, type InkMode } from './markdown';
import {
  copyThought,
  dismissWithUndo,
  resolveWithUndo,
  setThoughtStatus,
  thoughtSpeechText,
  togglePin,
  turnIntoNote,
} from './actions';
import { showToast } from './toast';
import './threads.css';

export interface ThreadCardProps {
  thought: Thought;
  active: boolean;
  variant: 'margin' | 'inline' | 'popover' | 'share';
  side?: 'left' | 'right';
  readOnly?: boolean;
}

const KIND_LABEL: Record<Thought['kind'], string> = {
  question: 'Question',
  remark: 'Remark',
  answer: 'Answer',
  sketch: 'Sketch',
};

/** A thread counts as new (and inks in) if it was created this recently when its card mounts. */
const FRESH_MS = 10_000;

function excerpt(s: string, n = 60): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function relativeTime(at: number, now = Date.now()): string {
  const d = Math.max(0, now - at);
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} min ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** The AI's opening messages (before the writer's first reply): what a collapsed card shows. */
function openingMessages(t: Thought): ThoughtMessage[] {
  const i = t.messages.findIndex((m) => m.author === 'user');
  return i === -1 ? t.messages : t.messages.slice(0, i);
}

function isThinking(m: ThoughtMessage): boolean {
  return m.author === 'ai' && !m.text && !m.svg;
}

export function ThreadCard({ thought, active, variant, side, readOnly }: ThreadCardProps) {
  const ro = !!readOnly || variant === 'share';
  const showAll = active || variant === 'share';
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const moreRef = useRef<OverflowMenuHandle>(null);
  const wantReplyFocus = useRef(false);
  const ai = useStore(sessionStore, (s) => s.ai);
  const streamingIds = useStreamingIds();

  // ---- ink-in bookkeeping: each message gets one animation mode for its whole life ----
  const mountedAt = useRef(Date.now());
  const seenAtMount = useRef<Set<string> | null>(null);
  if (!seenAtMount.current) seenAtMount.current = new Set(thought.messages.map((m) => m.id));
  const freshThought = useRef(thought.createdAt >= mountedAt.current - FRESH_MS);
  const modes = useRef(new Map<string, InkMode>());
  const inkFor = (m: ThoughtMessage): InkMode => {
    if (m.author !== 'ai') return 'none';
    const known = modes.current.get(m.id);
    if (known) return known;
    let mode: InkMode = 'none';
    if (streamingIds.has(m.id) || isThinking(m)) mode = 'flow';
    else if (!seenAtMount.current!.has(m.id) || freshThought.current) mode = 'stagger';
    modes.current.set(m.id, mode);
    return mode;
  };

  const pausedReason =
    ai && !ai.enabled ? ai.message || 'Replies are paused right now. Your writing is unaffected.' : null;

  useEffect(() => {
    if (active && wantReplyFocus.current) {
      wantReplyFocus.current = false;
      replyRef.current?.focus();
    }
  }, [active, expanded]);

  // Full screen: lock page scroll while open.
  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [expanded]);

  // ---- actions ----
  const activate = () => {
    if (!ro && !active) setActiveThought(thought.id);
  };

  /** Before the card leaves the margin, hand focus back to the page instead of losing it. */
  const releaseFocus = () => {
    const root = rootRef.current;
    if (!root || !root.contains(document.activeElement)) return;
    try {
      noteSession.get().editor?.view.dom.focus({ preventScroll: true });
    } catch {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  };

  const onResolve = () => {
    if (thought.status === 'resolved') {
      void setThoughtStatus(thought.id, 'open');
      return;
    }
    if (!thought.pinned) releaseFocus();
    setExpanded(false);
    void resolveWithUndo(thought.id);
  };

  const onDismiss = () => {
    releaseFocus();
    setExpanded(false);
    void dismissWithUndo(thought.id);
  };

  const onReplyButton = () => {
    wantReplyFocus.current = true;
    if (active) replyRef.current?.focus();
    else setActiveThought(thought.id);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending || pausedReason) return;
    setDraft('');
    setSending(true);
    try {
      await replyInThread(thought.id, text);
    } catch {
      setDraft((d) => (d ? d : text));
      showToast({ message: "That reply didn't go through. It's still in the box." });
    } finally {
      setSending(false);
    }
  };

  const onSpeak = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    const text = thoughtSpeechText(thought);
    if (!text) return;
    setSpeaking(true);
    Promise.resolve(speakText(text))
      .catch(() => showToast({ message: "Couldn't read this one aloud." }))
      .finally(() => setSpeaking(false));
  };

  const closeFull = () => {
    setExpanded(false);
    requestAnimationFrame(() => moreRef.current?.focus());
  };

  const menuItems: MenuItem[] = [
    { id: 'copy', label: 'Copy', testId: 'thread-copy', onSelect: () => void copyThought(thought) },
    { id: 'speak', label: speaking ? 'Stop reading' : 'Read aloud', testId: 'thread-speak', onSelect: onSpeak },
    { id: 'note', label: 'Turn into a note', testId: 'thread-to-note', onSelect: () => void turnIntoNote(thought.id) },
    expanded
      ? { id: 'full', label: 'Leave full screen', testId: 'thread-expand', onSelect: closeFull }
      : {
          id: 'full',
          label: 'Full screen',
          testId: 'thread-expand',
          onSelect: () => {
            activate();
            setExpanded(true);
          },
        },
  ];

  // ---- keyboard ----
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && active && !expanded) {
      e.stopPropagation();
      setActiveThought(null);
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target === rootRef.current && !active && !ro) {
      e.preventDefault();
      activate();
    }
  };

  const onClick = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as Element).closest('button, a, textarea, input, [role="menu"]')) return;
    activate();
  };

  // ---- rendering ----
  // Messages already shown in the card don't ink in a second time in the full-screen view.
  const shownInCard = useRef(new Set<string>());
  const renderMessages = (list: ThoughtMessage[], inFull = false): ReactNode =>
    list.map((m) => {
      let ink = inkFor(m);
      if (inFull && ink === 'stagger' && shownInCard.current.has(m.id)) ink = 'none';
      if (!inFull) shownInCard.current.add(m.id);
      return <MessageView key={m.id} m={m} ink={ink} streaming={streamingIds.has(m.id)} />;
    });

  const opening = openingMessages(thought);
  const hiddenCount = thought.messages.length - opening.length;
  const kindLabel = KIND_LABEL[thought.kind] ?? 'Note';
  const metaBits = [kindLabel, relativeTime(thought.updatedAt || thought.createdAt)];
  if (thought.status === 'resolved') metaBits.push('Resolved');

  const actionRow = (full: boolean) =>
    ro ? null : (
      <div className="thread-actions" role="group" aria-label="Note actions">
        <span className="thread-meta" aria-hidden={!showAll && !full}>
          {metaBits.join(' · ')}
          {thought.pinned && <span className="thread-pinned-mark"> · Pinned</span>}
        </span>
        <span className="thread-actions-buttons">
          {!showAll && !full && (
            <button
              type="button"
              className="thread-btn"
              data-testid="thread-reply"
              aria-label="Reply"
              title="Reply"
              onClick={onReplyButton}
            >
              <Icon name="reply" />
            </button>
          )}
          <button
            type="button"
            className="thread-btn"
            data-testid="thread-resolve"
            aria-label={thought.status === 'resolved' ? 'Reopen' : 'Resolve'}
            title={thought.status === 'resolved' ? 'Reopen' : 'Resolve: mark this as settled'}
            onClick={onResolve}
          >
            <Icon name={thought.status === 'resolved' ? 'reopen' : 'check'} />
          </button>
          <button
            type="button"
            className="thread-btn"
            data-testid="thread-dismiss"
            aria-label="Dismiss"
            title="Dismiss: hide this note"
            onClick={onDismiss}
          >
            <Icon name="close" />
          </button>
          <button
            type="button"
            className={`thread-btn${thought.pinned ? ' is-on' : ''}`}
            data-testid="thread-pin"
            aria-label={thought.pinned ? 'Unpin' : 'Pin'}
            aria-pressed={thought.pinned}
            title={thought.pinned ? 'Unpin' : 'Pin: keep this note in view'}
            onClick={() => void togglePin(thought.id)}
          >
            <Icon name="pin" />
          </button>
          <OverflowMenu ref={full ? undefined : moreRef} items={menuItems} label="More for this note" />
        </span>
      </div>
    );

  const replyBox = (
    <ReplyBox
      ref={replyRef}
      value={draft}
      onChange={setDraft}
      onSend={() => void send()}
      sending={sending}
      pausedReason={pausedReason}
    />
  );

  const classes = [
    'thread',
    `thread--${variant}`,
    side ? `thread--${side}` : '',
    active ? 'is-active' : '',
    thought.pinned ? 'is-pinned' : '',
    thought.status !== 'open' ? `is-${thought.status}` : '',
    freshThought.current ? 'is-arriving' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const card = (
    <article
      ref={rootRef}
      className={classes}
      data-testid="thread"
      data-thought-id={thought.id}
      data-kind={thought.kind}
      data-status={thought.status}
      aria-label={`${kindLabel} about “${excerpt(thought.quote)}”`}
      aria-current={active || undefined}
      tabIndex={ro ? undefined : 0}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {showAll && !expanded ? (
        <div className="thread-body">{renderMessages(thought.messages)}</div>
      ) : (
        <div className="thread-body">
          {renderMessages(opening)}
          {hiddenCount > 0 && (
            <p className="thread-more-count">
              {hiddenCount === 1 ? '1 more message' : `${hiddenCount} more messages`}
              {expanded ? ' · open in full screen' : ''}
            </p>
          )}
        </div>
      )}
      {showAll && !ro && !expanded && replyBox}
      {!expanded && actionRow(false)}
    </article>
  );

  return (
    <>
      {card}
      {expanded &&
        createPortal(
          <FullView quote={thought.quote} onClose={closeFull}>
            <div className="thread-body">{renderMessages(thought.messages, true)}</div>
            {!ro && replyBox}
            {actionRow(true)}
          </FullView>,
          document.body,
        )}
    </>
  );
}

function MessageView({ m, ink, streaming }: { m: ThoughtMessage; ink: InkMode; streaming: boolean }) {
  if (m.author === 'user') {
    return (
      <div className="thread-msg thread-msg--user" data-author="user">
        <p className="thread-user-text">{linkifyPlain(m.text)}</p>
      </div>
    );
  }
  const thinking = isThinking(m);
  return (
    <div className="thread-msg thread-msg--ai" data-author="ai">
      {thinking && (
        <span className="thread-thinking" role="status" aria-label="Thinking">
          <span aria-hidden="true" />
        </span>
      )}
      {m.svg ? (
        <DiagramView svg={m.svg} caption={m.text || undefined} autoplay={ink !== 'none'} />
      ) : m.text ? (
        <AiText text={m.text} sources={m.sources} streaming={streaming} inkIn={ink} />
      ) : null}
      {!thinking && m.sources?.length > 0 && <SourcesList sources={m.sources} />}
    </div>
  );
}

/** Full-screen reading view for one thread. Escape or the close button returns to the margin. */
function FullView({ quote, onClose, children }: { quote: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Tab' && ref.current) {
      const f = Array.from(
        ref.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return (
    <div className="thread-full" role="dialog" aria-modal="true" aria-label="Margin note, full screen" onKeyDown={onKeyDown}>
      <div className="thread-full-inner" ref={ref} data-testid="thread-full">
        <div className="thread-full-top">
          <blockquote className="thread-full-quote">{quote}</blockquote>
          <button
            ref={closeRef}
            type="button"
            className="thread-btn"
            data-testid="thread-collapse"
            aria-label="Leave full screen"
            title="Leave full screen (Esc)"
            onClick={onClose}
          >
            <Icon name="shrink" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
