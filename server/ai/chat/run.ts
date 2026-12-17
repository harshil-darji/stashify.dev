// OWNER: S11 side-chat. One chat turn, end to end (PLAN.md §11 S11, server algorithm):
// context (whole note or retrieved excerpts) -> cursor paragraph -> web -> other notes ->
// history with replayed tool results -> explicit memory -> stream -> save -> done.
import type { Ctx } from '../../lib/http';
import type { SseWriter } from '../../lib/sse';
import type { NoteRow } from '../../notes/access';
import type { AiProvider, ChatMsg, ContentPart } from '../provider/types';
import { ProviderError } from '../provider/types';
import { recordUsage } from '../usage';
import { buildSystemPrompt } from '../prompts/system';
import { resolvePersona } from '../../personas/resolve';
import { listMemories, addMemory } from '../../memory/repo';
import { webSearch, webSearchAvailable, formatSources } from '../../search/index';
import { searchNotes } from '../../library/search';
import { loadImageDataUrls } from '../../assets/store';
import { getPrefs } from '../../settings/prefs';
import type { ChatRequest } from '../../../shared/ai';
import type { ChatMessage, Memory, Source, ToolResult, User } from '../../../shared/types';
import { listChat, insertChatMessage } from './repo';
import { contentTerms, noteContext, terms } from './retrieval';
import {
  CHAT_RULES, GHOSTWRITE_FALLBACK, GHOSTWRITE_REMINDER, HISTORY_MESSAGES, looksGhostwritten, buildChatUserMessage, citedNumbers, formatHistory, formatNow,
  hasMemoryIntent, isGhostwriteRequest, memoryFromMarker, memoryFromUserText, safeStreamLength, stripMemoryMarker,
} from './prompt';

export const OTHER_NOTE_LIMIT = 4;
const OTHER_NOTE_CHARS = 700;

export interface ChatTurnInput {
  user: User;
  note: NoteRow;
  req: ChatRequest;
  provider: AiProvider;
  /** The user's message, already saved. */
  userMessage: ChatMessage;
  /** The AI message id announced in `start`. */
  aiMessageId: string;
}

/** Highest [n] used by any earlier AI message, so new web results get fresh numbers. */
function sourceOffset(history: ChatMessage[]): number {
  let max = 0;
  for (const m of history) for (const s of m.sources) max = Math.max(max, s.n);
  return max;
}

/** Best paragraphs of another note for this question (the FTS snippet alone is often too thin). */
function bestPassage(body: string, query: string, fallback: string): string {
  const q = new Set(terms(query).filter((t) => t.length > 2));
  const paras = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return fallback;
  let best = paras[0];
  let bestScore = -1;
  for (const p of paras) {
    const score = terms(p).filter((t) => q.has(t)).length;
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (bestScore <= 0 && fallback) return fallback;
  return best.length > OTHER_NOTE_CHARS ? `${best.slice(0, OTHER_NOTE_CHARS)}…` : best;
}

/** OTHER_NOTES for the user's question, or null when nothing relevant turned up. */
export function workspaceContext(ctx: Ctx, userId: string, noteId: string, text: string): { body: string; hits: number } | null {
  const words = [...new Set(contentTerms(text))];
  if (!words.length) return null;
  const seen = new Map<string, { title: string; snippet: string }>();
  const add = (q: string) => {
    for (const h of searchNotes(ctx, userId, q, { excludeNoteId: noteId, limit: OTHER_NOTE_LIMIT })) {
      if (h.noteId !== noteId && !seen.has(h.noteId)) seen.set(h.noteId, { title: h.title, snippet: h.snippet });
    }
  };
  add(text);
  if (seen.size < OTHER_NOTE_LIMIT) {
    // Natural questions rarely match as a whole phrase: also try the most specific words.
    for (const w of [...words].sort((a, b) => b.length - a.length).slice(0, 4)) {
      if (seen.size >= OTHER_NOTE_LIMIT) break;
      add(w);
    }
  }
  if (!seen.size) return null;
  const parts: string[] = [];
  for (const [id, hit] of [...seen].slice(0, OTHER_NOTE_LIMIT)) {
    const row = ctx.db
      .prepare('SELECT body_text FROM notes WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
      .get(id, userId) as { body_text: string } | undefined;
    if (!row) continue;
    parts.push(`[note: ${hit.title || 'Untitled'}]\n${bestPassage(row.body_text, text, hit.snippet)}`);
  }
  return parts.length ? { body: parts.join('\n\n'), hits: parts.length } : null;
}

function sameText(a: string, b: string): boolean {
  const n = (s: string) => s.toLowerCase().replace(/[\s.!]+$/u, '').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

/** Runs one turn and streams it. Never throws after the stream opened: errors become `error` events. */
export async function runChatTurn(ctx: Ctx, sse: SseWriter, input: ChatTurnInput): Promise<ChatMessage | null> {
  const { user, note, req, provider, aiMessageId } = input;
  const at = ctx.now();
  const tools: ToolResult[] = [];

  // Earlier turns (the just-saved user message is the last row; leave it out of the history).
  const earlier = listChat(ctx, user.id, note.id, HISTORY_MESSAGES + 1).filter((m) => m.id !== input.userMessage.id);

  // 2. The note: whole, or excerpts picked for this question.
  const noteText = req.noteText.length ? req.noteText : note.body_text;
  const near = (req.near ?? '').slice(0, 4000);
  const nc = noteContext(noteText, req.text, near, at);
  if (nc.tool) {
    tools.push(nc.tool);
    sse.send({ type: 'tool', result: nc.tool });
  }

  // 4. Web.
  const webWanted = req.web ?? note.web_enabled === 1;
  const webOn = webWanted && webSearchAvailable(ctx);
  let newSources: Source[] = [];
  let webBody: string | undefined;
  if (webOn) {
    const offset = sourceOffset(earlier);
    const found = await webSearch(ctx, req.text, { limit: 5, signal: sse.signal });
    newSources = found.map((s, i) => ({ ...s, n: offset + i + 1 }));
    const output = newSources.length ? formatSources(newSources) : 'No results.';
    const tr: ToolResult = { tool: 'web_search', input: req.text.slice(0, 500), output, at };
    tools.push(tr);
    sse.send({ type: 'tool', result: tr });
    if (newSources.length) {
      webBody = output;
      sse.send({ type: 'sources', sources: newSources });
    }
  }

  // 5. The user's other notes.
  let workspaceBody: string | undefined;
  const wsOn = req.workspace ?? getPrefs(ctx, user.id).workspaceSearch;
  if (wsOn) {
    const ws = workspaceContext(ctx, user.id, note.id, req.text);
    const tr: ToolResult = { tool: 'workspace_search', input: req.text.slice(0, 500), output: ws?.body ?? 'Nothing relevant in other notes.', at };
    tools.push(tr);
    sse.send({ type: 'tool', result: tr });
    workspaceBody = ws?.body;
  }

  // 6–8. Prompt.
  const memories = listMemories(ctx, user.id);
  const now = formatNow(at, req.timeZone);
  const ghost = isGhostwriteRequest(req.text);
  const system = [
    buildSystemPrompt({
      task: 'chat',
      persona: resolvePersona(ctx, user.id, note.persona_id),
      goal: note.goal,
      memories,
      userName: user.displayName,
      now,
      web: !!webBody,
    }),
    CHAT_RULES,
    ghost ? GHOSTWRITE_REMINDER : '',
  ].filter(Boolean).join('\n\n');
  const userText = buildChatUserMessage({
    now,
    title: req.title || note.title,
    goal: note.goal,
    note: nc,
    near,
    web: webBody,
    workspace: workspaceBody,
    history: earlier.length ? formatHistory(earlier) : undefined,
    message: req.text,
  });
  let content: string | ContentPart[] = userText;
  if (req.imageIds?.length && provider.vision) {
    const urls = await loadImageDataUrls(ctx, user.id, req.imageIds.slice(0, 4));
    if (urls.length) content = [{ type: 'text', text: userText }, ...urls.map((url) => ({ type: 'image_url' as const, image_url: { url } }))];
  }
  const messages: ChatMsg[] = [{ role: 'system', content: system }, { role: 'user', content }];

  // 9. Stream.
  let body = '';
  let shown = 0;
  let usage = { inputTokens: 0, outputTokens: 0 };
  try {
    for await (const ch of provider.stream({ messages, json: false, maxTokens: 1400, temperature: 0.5, signal: sse.signal })) {
      if (sse.closed) break;
      if (ch.type === 'delta') {
        body = (body + ch.text).replace(/^\s+/, '');
        // A ghostwriting request is checked whole before anything is shown (see the guard below).
        if (ghost) continue;
        const safe = safeStreamLength(body);
        if (safe > shown) {
          sse.send({ type: 'delta', text: body.slice(shown, safe) });
          shown = safe;
        }
      } else {
        usage = ch.result.usage;
      }
    }
  } catch (e) {
    recordUsage(ctx, user.id, { task: 'chat', counted: false, web: webOn, ...usage });
    if (!sse.closed) {
      const message = e instanceof ProviderError ? 'The model had trouble answering. Try again in a moment.' : 'Something went wrong while answering.';
      sse.send({ type: 'error', error: { error: 'model_error', message } });
    }
    return null;
  }
  if (sse.closed) {
    recordUsage(ctx, user.id, { task: 'chat', counted: false, web: webOn, ...usage });
    return null;
  }

  // 7. Memory: only on an explicit request; the marker is stripped either way.
  let saved: Memory | null = null;
  if (hasMemoryIntent(req.text)) {
    const fact = memoryFromMarker(body) ?? memoryFromUserText(req.text);
    if (fact && !memories.some((m) => sameText(m.text, fact))) {
      saved = addMemory(ctx, user.id, fact, 'chat');
      tools.push({ tool: 'memory_write', input: req.text.slice(0, 500), output: `Saved to About you: ${saved.text}`, at });
    }
  }
  let finalText = stripMemoryMarker(body);
  if (!finalText) finalText = saved ? 'Saved that to About you.' : 'I don\'t have anything useful to add to that.';
  // Guard (weakness 7): if the model wrote the piece anyway, the writer gets help, not an essay.
  if (ghost && looksGhostwritten(finalText)) finalText = GHOSTWRITE_FALLBACK;
  const shownText = body.slice(0, shown);
  if (finalText.startsWith(shownText) && finalText.length > shown) sse.send({ type: 'delta', text: finalText.slice(shown) });
  if (saved) sse.send({ type: 'memory', memory: saved });

  // Sources: this turn's results, plus earlier ones the reply still cites (kept in history).
  const cited = citedNumbers(finalText);
  const sources = [...newSources];
  for (const m of [...earlier].reverse()) {
    for (const s of m.sources) {
      if (cited.has(s.n) && !sources.some((x) => x.n === s.n)) sources.push(s);
    }
  }
  sources.sort((a, b) => a.n - b.n);

  const aiMessage = insertChatMessage(ctx, user.id, {
    id: aiMessageId, noteId: note.id, author: 'ai', text: finalText, sources, toolResults: tools,
  });
  recordUsage(ctx, user.id, { task: 'chat', counted: true, web: webOn, ...usage });
  sse.send({ type: 'done', message: aiMessage });
  return aiMessage;
}
