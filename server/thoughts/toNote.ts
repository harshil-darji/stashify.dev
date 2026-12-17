// OWNER: S05 ai-tasks. "Make a note" from a thread: the quote plus the conversation as Markdown.
import { AI_CALL_NAME } from '../../shared/brand';
import type { Thought } from '../../shared/types';

/** Title for a note made from a thread: the start of the quote. */
export function threadNoteTitle(t: Thought): string {
  const q = t.quote.replace(/\s+/g, ' ').trim();
  if (q.length <= 80) return q || 'From a margin note';
  const cut = q.slice(0, 79);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 40 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

const oneLine = (s: string) => s.replace(/\r\n?/g, '\n').trim();

/** Markdown body: the quote as a blockquote, then each message, then any sources. */
export function threadToMarkdown(t: Thought, fromTitle: string): string {
  const out: string[] = [];
  out.push(oneLine(t.quote).split('\n').map((l) => `> ${l}`).join('\n'));
  if (fromTitle.trim()) out.push(`*From “${fromTitle.trim().replace(/[*_]/g, '')}”*`);
  for (const m of t.messages) {
    const who = m.author === 'ai' ? AI_CALL_NAME : 'Me';
    const text = oneLine(m.text) || (m.svg ? '(a sketch)' : '');
    if (!text) continue;
    out.push(`**${who}:** ${text}${m.svg && m.text ? ' *(sketch)*' : ''}`);
  }
  const sources = t.messages.flatMap((m) => m.sources);
  const seen = new Set<string>();
  const list = sources.filter((s) => /^https?:\/\//i.test(s.url) && !seen.has(s.url) && (seen.add(s.url), true));
  if (list.length) out.push(list.map((s) => `- [${s.title.replace(/[[\]]/g, '')}](${s.url})`).join('\n'));
  return out.join('\n\n');
}
