// OWNER: S08 readalong-client. Small helpers shared by the read-along loop and the user actions:
// the note's title, the user's time zone, images near a block, the selection as a quote,
// and optimistic ("thinking") threads.
import type { Editor } from '@tiptap/core';
import { getHTMLFromFragment } from '@tiptap/core';
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import { Y_TITLE_FIELD, LEAF_TEXT, TEXTBLOCK_TYPES, BLOCK_ID_ATTR } from '../../../shared/doc';
import { occurrenceAt, sentenceAt } from '../../../shared/anchor';
import type { Thought, ThoughtKind, ThoughtMessage, ThoughtOrigin } from '../../../shared/types';
import { imageIdsNear } from '../images/imageExtension';
import { noteSession, upsertThoughts } from '../state/noteSession';

/** Id prefix of an AI message that is still being written (S09 shows it as a "thinking" ink line). */
export const PENDING_MESSAGE_PREFIX = 'pending-';
export const isPendingMessage = (m: Pick<ThoughtMessage, 'id'>): boolean => m.id.startsWith(PENDING_MESSAGE_PREFIX);

const MAX_QUOTE_CHARS = 2000;
const MAX_IMAGES = 4;

export function userTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

interface YTextLike { toString(): string }
interface YDocLike { getText(name: string): YTextLike }

/** Current title: the Y.Text bound to the title input when Collaboration is on, else the meta title. */
export function noteTitle(editor: Editor | null, fallback = ''): string {
  try {
    const ext = editor?.extensionManager.extensions.find((e) => e.name === 'collaboration');
    const doc = (ext?.options as { document?: YDocLike } | undefined)?.document;
    if (doc && typeof doc.getText === 'function') {
      const t = doc.getText(Y_TITLE_FIELD).toString();
      if (t.trim()) return t;
    }
  } catch {
    /* fall through */
  }
  return fallback || noteSession.get().meta?.title || '';
}

export const isTextblockNode = (n: PMNode): boolean => (TEXTBLOCK_TYPES as readonly string[]).includes(n.type.name);

/** Asset ids of images in or next to the blocks at these positions (max 4). */
export function imageIdsAround(editor: Editor, positions: number[]): string[] {
  try {
    if (!editor.schema.nodes.image) return [];
    const doc = editor.state.doc;
    const ids = new Set<string>();
    const seen = new Set<number>();
    for (const pos of positions) {
      if (pos < 0 || pos > doc.content.size) continue;
      const index = doc.resolve(pos).index(0);
      for (let i = Math.max(0, index - 1); i < Math.min(doc.childCount, index + 2); i++) {
        if (seen.has(i)) continue;
        seen.add(i);
        const html = getHTMLFromFragment(Fragment.from(doc.child(i)), editor.schema);
        for (const id of imageIdsNear(html)) ids.add(id);
      }
      if (ids.size >= MAX_IMAGES) break;
    }
    return [...ids].slice(0, MAX_IMAGES);
  } catch {
    return [];
  }
}

const leafText = (node: PMNode): string => LEAF_TEXT[node.type.name]?.(node.attrs) ?? '';

export interface SelectionQuote {
  quote: string;
  blockId: string | null;
  occurrence: number;
  /** Position of the textblock the quote is in. */
  blockPos: number;
}

/**
 * The selection as a thread quote. Quotes never span blocks, so a selection running over several
 * blocks is clipped to its first block. An empty selection gives null unless `sentenceIfEmpty`,
 * which then quotes the sentence around the caret.
 */
export function selectionQuote(editor: Editor, sentenceIfEmpty = false): SelectionQuote | null {
  const { selection, doc } = editor.state;
  const $from = selection.$from;
  let depth = $from.depth;
  while (depth > 0 && !isTextblockNode($from.node(depth))) depth--;
  if (depth === 0) return null;
  const block = $from.node(depth);
  const blockStart = $from.start(depth);
  const blockEnd = $from.end(depth);
  const fullText = doc.textBetween(blockStart, blockEnd, '\n', leafText);
  const blockId = (block.attrs[BLOCK_ID_ATTR] as string | null | undefined) || null;
  const offsetOf = (pos: number) => doc.textBetween(blockStart, pos, '\n', leafText).length;

  if (selection.empty) {
    if (!sentenceIfEmpty) return null;
    const s = sentenceAt(fullText, offsetOf(selection.from));
    if (!s) return null;
    return { quote: s.text, blockId, occurrence: occurrenceAt(fullText, s.text, s.start), blockPos: $from.before(depth) };
  }
  const end = Math.min(selection.to, blockEnd);
  const raw = doc.textBetween(selection.from, end, '\n', leafText);
  const lead = raw.length - raw.trimStart().length;
  let quote = raw.trim();
  if (!quote) return null;
  if (quote.length > MAX_QUOTE_CHARS) quote = quote.slice(0, MAX_QUOTE_CHARS).trimEnd();
  const start = offsetOf(selection.from) + lead;
  return { quote, blockId, occurrence: occurrenceAt(fullText, quote, start), blockPos: $from.before(depth) };
}

export interface DraftParams {
  id: string;
  noteId: string;
  kind: ThoughtKind;
  origin: ThoughtOrigin;
  quote: string;
  blockId: string | null;
  occurrence?: number;
}

/** An optimistic thread with one empty AI message: the card shows a "thinking" line until text streams in. */
export function draftThought(p: DraftParams): Thought {
  const now = Date.now();
  return {
    id: p.id,
    noteId: p.noteId,
    kind: p.kind,
    status: 'open',
    pinned: false,
    origin: p.origin,
    quote: p.quote,
    blockId: p.blockId,
    occurrence: p.occurrence ?? 0,
    personaId: noteSession.get().meta?.personaId ?? null,
    personaVersionId: null,
    createdAt: now,
    updatedAt: now,
    messages: [pendingMessage(p.id, now)],
  };
}

export function pendingMessage(thoughtId: string, at = Date.now(), suffix = thoughtId): ThoughtMessage {
  return { id: `${PENDING_MESSAGE_PREFIX}${suffix}`, thoughtId, author: 'ai', text: '', svg: null, sources: [], createdAt: at };
}

/** Apply a change to one thread's messages in noteSession (no-op if the thread is gone). */
export function updateThought(id: string, fn: (t: Thought) => Thought): void {
  const t = noteSession.get().thoughts.find((x) => x.id === id);
  if (t) upsertThoughts([fn(t)]);
}

/** Append streamed text to a pending AI message. */
export function appendPending(thoughtId: string, messageId: string, text: string): void {
  updateThought(thoughtId, (t) => ({
    ...t,
    messages: t.messages.map((m) => (m.id === messageId ? { ...m, text: m.text + text } : m)),
  }));
}
