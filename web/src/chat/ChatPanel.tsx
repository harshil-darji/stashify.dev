// OWNER: S11 side-chat. Note-scoped chat drawer (Mod-J): history, three starter prompts,
// streaming answers in serif, sources and tool steps shown, memory-saved chip with undo,
// copy, clear, pin an answer into the margin. Web + "my other notes" toggles.
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { ChatMessage, Source, ToolResult } from '../../../shared/types';
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { AiText } from '../threads/AiText';
import { SourcesList } from '../threads/SourcesList';
import { copyText } from '../threads/actions';
import { linkifyPlain } from '../threads/markdown';
import { DiagramView } from '../diagrams/DiagramView';
import { CHAT_QUOTE_EVENT, type ChatQuoteDetail } from '../editor/events';
import {
  chatStore, clearChat, currentNoticeDetail, decideApproval, dismissMemory, flash, isDrawerPinned, loadChat, pinToMargin, sendChat, setDrawerPinned, stopChat,
  undoMemory, type StreamingTurn,
} from './chatStore';
import { ApprovalCard } from './ApprovalCard';
import { ErrorDetails } from '../ai/ErrorDetails';
import type { ToolApproval } from '../../../shared/connectors';
import { pickStarters } from './starters';
import { ResizeHandle } from '../panes/ResizeHandle';
import './chat.css';

const EXCERPT_SEP = '\n\n[…]\n\n';

/** One faint line per tool step: what the AI looked at for this answer. */
export function toolLabel(t: ToolResult): string {
  switch (t.tool) {
    case 'note_excerpts': {
      const parts = t.output.split(EXCERPT_SEP).length;
      return `Looked at ${parts} parts of this note`;
    }
    case 'web_search':
      return t.output.trim() === 'No results.' ? 'Searched the web, nothing useful came back' : 'Searched the web';
    case 'workspace_search': {
      const hits = (t.output.match(/^\[note: /gm) ?? []).length;
      return hits ? `Searched your other notes (${hits} found)` : 'Searched your other notes, nothing relevant';
    }
    case 'memory_write':
      return 'Saved to About you';
    case 'connector': {
      const c = t.connector;
      if (!c) return 'Used a connected app';
      const base = `${c.name} · ${c.toolName}`;
      if (c.status === 'denied') return `${base} · declined`;
      if (c.status === 'expired') return `${base} · expired`;
      if (c.status === 'error') return `${base} · failed`;
      return base;
    }
    default:
      return 'Looked something up';
  }
}

function ToolSteps({ tools }: { tools: ToolResult[] }) {
  if (!tools.length) return null;
  return (
    <ul className="chat-tools" aria-label="What was looked at">
      {tools.map((t, i) => (
        <li key={`${t.tool}-${i}`} className="chat-tool">{toolLabel(t)}</li>
      ))}
    </ul>
  );
}

function Approvals(props: { approvals: ToolApproval[] | undefined; busy: boolean; deciding?: string | null; onDecide?(a: ToolApproval, d: 'approve' | 'deny'): void }) {
  if (!props.approvals?.length) return null;
  return (
    <div className="chat-approvals">
      {props.approvals.map((a) => (
        <ApprovalCard
          key={a.callId}
          approval={a}
          busy={props.busy || props.deciding === a.callId || !props.onDecide}
          onDecide={(d) => props.onDecide?.(a, d)}
        />
      ))}
    </div>
  );
}

function AiMessage({ m, flashText, busy, resuming, deciding, onDecide }: {
  m: ChatMessage;
  flashText?: string;
  busy: boolean;
  resuming: boolean;
  deciding: string | null;
  onDecide(a: ToolApproval, d: 'approve' | 'deny'): void;
}) {
  return (
    <div className={`chat-msg is-ai${resuming ? ' is-streaming' : ''}`} data-testid="chat-message" data-author="ai" data-streaming={resuming ? 'true' : undefined}>
      <ToolSteps tools={m.toolResults} />
      <AiText text={m.text} sources={m.sources} streaming={resuming || undefined} />
      {m.svg && <DiagramView svg={m.svg} />}
      <SourcesList sources={m.sources} />
      <Approvals approvals={m.approvals} busy={busy} deciding={deciding} onDecide={onDecide} />
      {/* A turn paused on an approval has no text yet: nothing to copy or pin. */}
      {m.text.trim() !== '' && <div className="chat-msg-actions">
        <button
          type="button"
          className="chat-link"
          data-testid="chat-copy"
          onClick={async () => flash(m.id, (await copyText(m.text)) ? 'Copied' : 'Could not copy')}
        >
          Copy
        </button>
        <button type="button" className="chat-link" data-testid="chat-pin" onClick={() => void pinToMargin(m.id)} title="Pin this answer next to the sentence your cursor is on">
          Pin to margin
        </button>
        {flashText && <span className="chat-flash" role="status">{flashText}</span>}
      </div>}
    </div>
  );
}

function UserMessage({ m }: { m: ChatMessage }) {
  return (
    <div className="chat-msg is-user" data-testid="chat-message" data-author="user">
      <p className="chat-user-text">{linkifyPlain(m.text)}</p>
    </div>
  );
}

const NO_SOURCES: Source[] = [];

function StreamingMessage({ turn }: { turn: StreamingTurn }) {
  return (
    <div className="chat-msg is-ai is-streaming" data-testid="chat-message" data-author="ai" data-streaming="true">
      <ToolSteps tools={turn.tools} />
      {turn.text ? <AiText text={turn.text} sources={turn.sources.length ? turn.sources : NO_SOURCES} streaming /> : <p className="chat-thinking">Thinking…</p>}
      <SourcesList sources={turn.sources} />
      <Approvals approvals={turn.approvals} busy />
    </div>
  );
}

export function ChatPanel({ noteId, onClose }: { noteId: string; onClose(): void }) {
  const state = useStore(chatStore, (s) => s);
  const noticeDetail = currentNoticeDetail(state);
  const meta = useStore(noteSession, (s) => s.meta);
  const ai = useStore(sessionStore, (s) => s.ai);
  const prefs = useStore(sessionStore, (s) => s.prefs);
  const [draft, setDraft] = useState('');
  const [web, setWeb] = useState<boolean>(() => !!noteSession.get().meta?.webEnabled);
  const [workspace, setWorkspace] = useState<boolean>(() => sessionStore.get().prefs.workspaceSearch);
  const [pinned, setPinned] = useState(isDrawerPinned);
  const [confirmClear, setConfirmClear] = useState(false);
  const [seed, setSeed] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const titleId = useId();

  useEffect(() => {
    void loadChat(noteId);
    setConfirmClear(false);
  }, [noteId]);
  useEffect(() => {
    setWeb(!!meta?.webEnabled);
  }, [meta?.id, meta?.webEnabled]);
  useEffect(() => {
    setWorkspace(prefs.workspaceSearch);
  }, [prefs.workspaceSearch]);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  // "Take to chat" from the selection toolbar: quote the passage in the input, ready to ask about.
  useEffect(() => {
    const onQuote = (e: Event) => {
      const quote = (e as CustomEvent<ChatQuoteDetail>).detail?.quote?.trim();
      if (!quote) return;
      const quoted = quote.split('\n').map((l) => `> ${l}`).join('\n');
      setDraft((d) => `${quoted}\n\n${d}`);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    };
    window.addEventListener(CHAT_QUOTE_EVENT, onQuote);
    return () => window.removeEventListener(CHAT_QUOTE_EVENT, onQuote);
  }, []);
  useEffect(() => {
    if (state.draftBack) {
      setDraft((d) => d || state.draftBack!);
      chatStore.patch({ draftBack: null });
    }
  }, [state.draftBack]);

  // Keep the newest words in view while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [state.messages, state.streaming?.text, state.streaming?.tools.length]);

  const webAvailable = ai ? ai.webSearch : true;
  const aiOff = !!ai && !ai.enabled;
  const busy = !!state.streaming || !!state.resumingId;
  const empty = state.status !== 'loading' && state.messages.length === 0 && !busy;
  const cowriter = !!meta?.cowriter;
  const starters = pickStarters(noteId, seed, 3, cowriter);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy || aiOff) return;
    setDraft('');
    stick.current = true;
    void sendChat(t, { web: webAvailable ? web : false, workspace });
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };
  const onInputKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  };
  const onPanelKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      if (busy) stopChat();
      else onClose();
    }
  };
  const togglePinned = () => {
    setDrawerPinned(!pinned);
    setPinned(!pinned);
  };

  return (
    <aside className="chat-panel" data-testid="chat-panel" aria-labelledby={titleId} onKeyDown={onPanelKey}>
      <header className="chat-head">
        <h2 className="chat-title" id={titleId}>Chat about this note</h2>
        <div className="chat-head-actions">
          <button
            type="button"
            className="chat-pill"
            aria-pressed={pinned}
            data-testid="chat-keep-open"
            title="Keep the chat open when you move between notes, on this device"
            onClick={togglePinned}
          >
            {pinned ? 'Kept open' : 'Keep open'}
          </button>
          {confirmClear ? (
            <span className="chat-confirm" role="group" aria-label="Clear this chat?">
              <span>Clear all?</span>
              <button type="button" className="chat-pill is-danger" data-testid="chat-clear-confirm" onClick={() => { setConfirmClear(false); void clearChat(); }}>Clear</button>
              <button type="button" className="chat-pill" onClick={() => setConfirmClear(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" className="chat-pill" data-testid="chat-clear" disabled={!state.messages.length && !busy} onClick={() => setConfirmClear(true)}>
              Clear
            </button>
          )}
          <button type="button" className="chat-icon" aria-label="Close chat" data-testid="chat-close" onClick={onClose}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      <div
        className="chat-log"
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {state.status === 'loading' && <p className="chat-quiet">Opening the conversation…</p>}
        {empty && (
          <div className="chat-starters">
            <p className="chat-quiet" data-testid="chat-intro">
              {cowriter
                ? 'Co-writer is on for this note. Ask me to draft, rewrite or expand it, or to question and check it.'
                : "Ask about this note. I can question it, check it, or look things up. I won't write it for you."}
            </p>
            <ul>
              {starters.map((s) => (
                <li key={s}>
                  <button type="button" className="chat-starter" data-testid="chat-starter" disabled={aiOff} onClick={() => send(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="chat-link" onClick={() => setSeed((n) => n + 1)}>Other ideas</button>
          </div>
        )}
        {state.messages.map((m) =>
          m.author === 'user' ? <UserMessage key={m.id} m={m} /> : (
            <AiMessage
              key={m.id}
              m={m}
              flashText={state.flash[m.id]}
              busy={busy}
              resuming={state.resumingId === m.id}
              deciding={state.deciding}
              onDecide={(a, d) => { stick.current = true; void decideApproval(noteId, a, d); }}
            />
          ),
        )}
        {state.streaming && <StreamingMessage turn={state.streaming} />}
      </div>

      {state.memory && (
        <div className="chat-memory" data-testid="chat-memory" role="status">
          {state.memory.undone ? (
            <span>Removed from About you</span>
          ) : (
            <>
              <span className="chat-memory-text" title={state.memory.item.text}>Saved to About you</span>
              <span aria-hidden="true"> · </span>
              <button type="button" className="chat-link" data-testid="chat-memory-undo" onClick={() => void undoMemory()}>Undo</button>
            </>
          )}
          <button type="button" className="chat-icon is-small" aria-label="Dismiss" onClick={dismissMemory}><span aria-hidden="true">×</span></button>
        </div>
      )}

      {(state.notice || aiOff) && (
        <p className="chat-notice" role="status" data-testid="chat-notice">
          {aiOff ? (ai?.message ?? 'The AI is resting right now. Your writing still saves as usual.') : state.notice}
          {!aiOff && noticeDetail && <ErrorDetails detail={noticeDetail} testId="chat-error-details" placement="top" />}
        </p>
      )}

      <form className="chat-compose" onSubmit={onSubmit}>
        <div className="chat-toggles">
          <label className="chat-toggle" title={webAvailable ? 'Search the web for this question' : 'Web search is not set up on this server'}>
            <input type="checkbox" data-testid="chat-web" checked={webAvailable && web} disabled={!webAvailable} onChange={(e) => setWeb(e.target.checked)} />
            <span>Web</span>
          </label>
          <label className="chat-toggle" title="Also look in your other notes">
            <input type="checkbox" data-testid="chat-workspace" checked={workspace} onChange={(e) => setWorkspace(e.target.checked)} />
            <span>My other notes</span>
          </label>
        </div>
        <div className="chat-input-row">
          <textarea
            ref={inputRef}
            className="chat-input"
            data-testid="chat-input"
            aria-label="Message"
            placeholder="Ask about this note…"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onInputKey}
          />
          {busy ? (
            <button type="button" className="chat-send" data-testid="chat-stop" onClick={stopChat}>Stop</button>
          ) : (
            <button type="submit" className="chat-send" data-testid="chat-send" disabled={!draft.trim() || aiOff}>Send</button>
          )}
        </div>
      </form>
      <ResizeHandle pane="chat" grows="left" />
    </aside>
  );
}
