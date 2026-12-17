// OWNER: S06 editor. DOM events the editor raises for other features (window-level CustomEvents).

/**
 * "Take to chat" in the selection toolbar: noteSession.chatOpen is set to true, then this event
 * fires on `window` with the selected passage. The side chat (S11) may listen and prefill its input.
 */
export const CHAT_QUOTE_EVENT = 'editor:chat-quote';

export interface ChatQuoteDetail {
  /** The selected text, as plain text. */
  quote: string;
}
