// OWNER: S11 side-chat. The "Chat" button for the note's top bar (data-testid="chat-button").
// Mod-J itself is bound by the shell (web/src/lib/shortcuts.ts); it should call toggleChat().
// When the drawer is "kept open" on this device, opening a note opens the chat too.
import { useEffect } from 'react';
import { useStore } from '../lib/store';
import { shortcutLabel } from '../lib/shortcuts';
import { noteSession } from '../state/noteSession';
import { isDrawerPinned, toggleChat } from './chatStore';
import './chat.css';

export function ChatButton({ className }: { className?: string }) {
  const open = useStore(noteSession, (s) => s.chatOpen);
  const noteId = useStore(noteSession, (s) => s.noteId);
  useEffect(() => {
    if (noteId && isDrawerPinned() && !noteSession.get().chatOpen) toggleChat(true);
  }, [noteId]);
  const hint = shortcutLabel('J');
  return (
    <button
      type="button"
      className={`chat-button${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      data-testid="chat-button"
      aria-pressed={open}
      aria-keyshortcuts="Control+J Meta+J"
      title={`${open ? 'Close' : 'Open'} chat (${hint})`}
      onClick={() => toggleChat()}
    >
      Chat <span className="chat-button-key" aria-hidden="true">{hint}</span>
    </button>
  );
}
