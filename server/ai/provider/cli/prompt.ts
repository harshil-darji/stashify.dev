// Turn a chat transcript into one prompt for a command-line tool that takes a single message.
import type { ChatMsg } from '../types';

export const CLI_JSON_LINE =
  'Reply with only one JSON object, exactly as described above: no code fences, no prose before or after it.';
export const CLI_IMAGE_PLACEHOLDER = '[an image was attached here; it is not available in this mode]';

function textOf(m: ChatMsg): string {
  if (typeof m.content === 'string') return m.content;
  return m.content.map((p) => (p.type === 'text' ? p.text : CLI_IMAGE_PLACEHOLDER)).join('\n');
}

const LABELS: Record<ChatMsg['role'], string> = { system: 'System', user: 'User', assistant: 'Assistant', tool: 'Tool result' };

/**
 * System messages first (joined), then a labelled transcript. A single user message with no
 * history is passed as is, so the common case reads like a plain request. In JSON mode a firm
 * last line asks for one JSON object; replies are still parsed defensively.
 */
export function flattenMessages(messages: ChatMsg[], json: boolean): string {
  const system = messages.filter((m) => m.role === 'system').map(textOf).map((s) => s.trim()).filter(Boolean);
  const rest = messages.filter((m) => m.role !== 'system');
  const parts: string[] = [];
  if (system.length) parts.push(system.join('\n\n'));
  if (rest.length === 1 && rest[0].role === 'user') {
    parts.push(textOf(rest[0]).trim());
  } else if (rest.length) {
    parts.push(
      'Conversation so far:\n\n' +
        rest.map((m) => `### ${LABELS[m.role]}\n${textOf(m).trim()}`).join('\n\n') +
        '\n\nWrite the next Assistant message.',
    );
  }
  if (json) parts.push(CLI_JSON_LINE);
  return parts.join('\n\n');
}
