// OWNER: S11 side-chat. One chat turn, end to end (PLAN.md §11 S11, server algorithm):
// context (whole note or retrieved excerpts) -> cursor paragraph -> web -> other notes ->
// history with replayed tool results -> explicit memory -> stream -> save -> done.
// Slice C: the stream is a tool loop (toolLoop.ts) over the writer's connected apps. A turn
// can pause on an approval (saved with what was shown so far) and resume on the same message
// (resumeChatTurn); memory and the ghostwriting guard run only when the turn finishes.
import type { Ctx } from '../../lib/http';
import type { SseWriter } from '../../lib/sse';
import type { NoteRow } from '../../notes/access';
import type { AiProvider, ChatMsg, ContentPart } from '../provider/types';
import { ProviderError } from '../provider/types';
import { recordUsage } from '../usage';
import { chatErrorBody, viewerIsOwner } from '../errorDetail';
import { buildSystemPrompt } from '../prompts/system';
import { resolvePersona } from '../../personas/resolve';
import { listMemories, addMemory } from '../../memory/repo';
import { webSearch, webSearchAvailable, formatSources } from '../../search/index';
import { searchNotes } from '../../library/search';
import { loadImageDataUrls } from '../../assets/store';
import { getPrefs } from '../../settings/prefs';
import type { ChatRequest } from '../../../shared/ai';
import type { ChatMessage, Memory, Source, ToolResult, User } from '../../../shared/types';
import { MAX_TOOLS_OFFERED } from '../../../shared/connectors';
import { getConnectorRuntime } from '../../connectors/index';
import type { ChatToolBinding, ConnectorRuntime } from '../../connectors/contract';
import { listChat, insertChatMessage, setMessageApprovalStatus, updateChatMessage } from './repo';
import {
  finishToolCall, parseToolArgs, savePendingTurn, takePendingTurn, type LoopState, type PendingTurn, type ToolCallRow,
} from './approvals';
import { callConnector, processQueue, recordCallResult, runRounds, type CallInfo, type LoopEnv, type LoopOutcome } from './toolLoop';
import { contentTerms, noteContext, terms } from './retrieval';
import {
  chatRules, CONNECTOR_RULES, GHOSTWRITE_FALLBACK, GHOSTWRITE_REMINDER, HISTORY_MESSAGES, looksGhostwritten, buildChatUserMessage, citedNumbers, formatHistory, formatNow,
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
    const found = await webSearch(ctx, req.text, { limit: 5, signal: sse.signal, provider });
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
  // Co-writer notes want the writing: no reminder to refuse, no guard swapping the draft out.
  const cowriter = note.cowriter === 1;
  const ghost = !cowriter && isGhostwriteRequest(req.text);
  const system = [
    buildSystemPrompt({
      task: 'chat',
      persona: resolvePersona(ctx, user.id, note.persona_id),
      goal: note.goal,
      memories,
      userName: user.displayName,
      now,
      web: !!webBody,
      cowriter,
    }),
    chatRules(cowriter),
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

  // 9. Stream, with the writer's connected apps as tools (never for a ghostwriting request).
  const runtime = getConnectorRuntime();
  const bindings = await offeredTools(ctx, runtime, provider, user.id, ghost, sse.signal);
  if (bindings.length) messages[0] = { role: 'system', content: `${system}\n\n${CONNECTOR_RULES}` };
  const state: LoopState = {
    messages, queue: [], round: 0, body: '', shown: 0, toolResults: tools, sources: newSources,
    sourceOffset: sourceOffset(earlier), approvals: [], usage: { inputTokens: 0, outputTokens: 0 },
  };
  const env: LoopEnv = { ctx, sse, userId: user.id, noteId: note.id, messageId: aiMessageId, provider, runtime, bindings, ghost };
  const meta: TurnMeta = { user, noteId: note.id, messageId: aiMessageId, userMessageId: input.userMessage.id, userText: req.text, webOn, ghost, isNew: true, earlier };

  let outcome: LoopOutcome;
  try {
    outcome = await runRounds(env, state);
  } catch (e) {
    return turnFailed(ctx, sse, meta, state, provider, e);
  }
  return settleTurn(ctx, sse, meta, state, outcome);
}

/** Who and what a turn is for (the parts that don't change while it runs). */
interface TurnMeta {
  user: User;
  noteId: string;
  messageId: string;
  userMessageId: string;
  userText: string;
  webOn: boolean;
  ghost: boolean;
  /** true: the AI message is inserted; false: a resumed turn rewrites it in place. */
  isNew: boolean;
  /** Earlier messages, for sources the reply still cites. */
  earlier: ChatMessage[];
}

/** Tools from the writer's connected apps, or [] when the model can't use them or the turn mustn't. */
async function offeredTools(ctx: Ctx, runtime: ConnectorRuntime, provider: AiProvider, userId: string, ghost: boolean, signal: AbortSignal): Promise<ChatToolBinding[]> {
  if (!provider.tools || ghost) return [];
  try {
    return (await runtime.toolsForUser(ctx, userId, { signal })).slice(0, MAX_TOOLS_OFFERED);
  } catch (e) {
    console.error('[chat] could not list app tools:', e instanceof Error ? e.message : e);
    return [];
  }
}

const zeroUsage = () => ({ inputTokens: 0, outputTokens: 0 });

/** Writes what the client has so far (shown text, results, approvals) to the AI message. */
function saveProgress(ctx: Ctx, meta: TurnMeta, state: LoopState): ChatMessage | null {
  const text = state.body.slice(0, state.shown);
  const parts = { text, sources: state.sources, toolResults: state.toolResults, approvals: state.approvals };
  return meta.isNew
    ? insertChatMessage(ctx, meta.user.id, { id: meta.messageId, noteId: meta.noteId, author: 'ai', ...parts })
    : updateChatMessage(ctx, meta.user.id, meta.noteId, meta.messageId, parts);
}

function turnFailed(ctx: Ctx, sse: SseWriter, meta: TurnMeta, state: LoopState, provider: AiProvider, e: unknown): null {
  if (!(e instanceof ProviderError)) console.error('[chat]', e instanceof Error ? e.message : e);
  recordUsage(ctx, meta.user.id, { task: 'chat', counted: false, web: meta.webOn, ...state.usage });
  // A resumed turn keeps its message: record how the decided calls ended.
  if (!meta.isNew) saveProgress(ctx, meta, state);
  // The friendly line, plus what went wrong for the "Details" popover next to it.
  if (!sse.closed) sse.send({ type: 'error', error: chatErrorBody(e, { provider, owner: viewerIsOwner(ctx, meta.user.id) }) });
  return null;
}

async function settleTurn(ctx: Ctx, sse: SseWriter, meta: TurnMeta, state: LoopState, outcome: LoopOutcome): Promise<ChatMessage | null> {
  if (outcome.kind === 'closed' || sse.closed) {
    recordUsage(ctx, meta.user.id, { task: 'chat', counted: false, web: meta.webOn, ...state.usage });
    if (!meta.isNew) saveProgress(ctx, meta, state);
    return null;
  }
  if (outcome.kind === 'paused') return pauseTurn(ctx, sse, meta, state, outcome.callId, outcome.toolCallId);
  return finishTurn(ctx, sse, meta, state);
}

/**
 * The turn waits for the writer. The memory and ghostwriting guards run only when it finishes;
 * for now the message keeps the text shown so far, its results and the pending approval.
 */
function pauseTurn(ctx: Ctx, sse: SseWriter, meta: TurnMeta, state: LoopState, callId: string, toolCallId: string): ChatMessage | null {
  recordUsage(ctx, meta.user.id, { task: 'chat', counted: meta.isNew, web: meta.webOn, ...state.usage });
  state.usage = zeroUsage();
  const message = saveProgress(ctx, meta, state);
  if (!message) {
    sse.send({ type: 'error', error: { error: 'not_found', message: 'That conversation is gone.' } });
    return null;
  }
  const turn: PendingTurn = {
    ...state, v: 1, noteId: meta.noteId, messageId: meta.messageId, userMessageId: meta.userMessageId, userText: meta.userText,
    pausedCallId: callId, pausedToolCallId: toolCallId, webOn: meta.webOn,
  };
  savePendingTurn(ctx, meta.user.id, turn);
  sse.send({ type: 'done', message });
  return message;
}

/** Memory, the ghostwriting guard, cited sources, then save and `done`. */
function finishTurn(ctx: Ctx, sse: SseWriter, meta: TurnMeta, state: LoopState): ChatMessage | null {
  const { user } = meta;
  const at = ctx.now();
  const body = state.body;

  // 7. Memory: only on an explicit request; the marker is stripped either way.
  let saved: Memory | null = null;
  if (hasMemoryIntent(meta.userText)) {
    const memories = listMemories(ctx, user.id);
    const fact = memoryFromMarker(body) ?? memoryFromUserText(meta.userText);
    if (fact && !memories.some((m) => sameText(m.text, fact))) {
      saved = addMemory(ctx, user.id, fact, 'chat');
      state.toolResults.push({ tool: 'memory_write', input: meta.userText.slice(0, 500), output: `Saved to About you: ${saved.text}`, at });
    }
  }
  let finalText = stripMemoryMarker(body);
  if (!finalText) finalText = saved ? 'Saved that to About you.' : 'I don\'t have anything useful to add to that.';
  // Guard (weakness 7): if the model wrote the piece anyway, the writer gets help, not an essay.
  if (meta.ghost && looksGhostwritten(finalText)) finalText = GHOSTWRITE_FALLBACK;
  const shownText = body.slice(0, state.shown);
  if (finalText.startsWith(shownText) && finalText.length > state.shown) sse.send({ type: 'delta', text: finalText.slice(state.shown) });
  if (saved) sse.send({ type: 'memory', memory: saved });

  // Sources: this turn's results, plus earlier ones the reply still cites (kept in history).
  const cited = citedNumbers(finalText);
  const sources = [...state.sources];
  for (const m of [...meta.earlier].reverse()) {
    for (const s of m.sources) {
      if (cited.has(s.n) && !sources.some((x) => x.n === s.n)) sources.push(s);
    }
  }
  sources.sort((a, b) => a.n - b.n);

  const parts = { text: finalText, sources, toolResults: state.toolResults, approvals: state.approvals };
  const aiMessage = meta.isNew
    ? insertChatMessage(ctx, user.id, { id: meta.messageId, noteId: meta.noteId, author: 'ai', ...parts })
    : updateChatMessage(ctx, user.id, meta.noteId, meta.messageId, parts);
  recordUsage(ctx, user.id, { task: 'chat', counted: meta.isNew, web: meta.webOn, ...state.usage });
  if (!aiMessage) {
    sse.send({ type: 'error', error: { error: 'not_found', message: 'That conversation is gone.' } });
    return null;
  }
  sse.send({ type: 'done', message: aiMessage });
  return aiMessage;
}

export interface ResumeInput {
  user: User;
  noteId: string;
  provider: AiProvider;
  /** The call the writer just decided (status 'approved' or 'denied'). */
  call: ToolCallRow;
}

/**
 * Carries on a paused turn after the writer decided, on the same AI message. Approving runs the
 * stored arguments (never the client's); declining tells the model so. Then the rest of the
 * round's calls, then more rounds, which may pause again. Never throws once the stream is open.
 */
export async function resumeChatTurn(ctx: Ctx, sse: SseWriter, input: ResumeInput): Promise<ChatMessage | null> {
  const { user, call, provider } = input;
  const turn = takePendingTurn(ctx, user.id, call.message_id);
  if (!turn || turn.pausedCallId !== call.id || turn.noteId !== input.noteId) {
    // Nothing to carry on (superseded, cleared, or past its time): the call never runs.
    ctx.db.prepare("UPDATE chat_tool_calls SET status = 'expired' WHERE id = ? AND status IN ('approved','denied')").run(call.id);
    setMessageApprovalStatus(ctx, user.id, call.message_id, new Set([call.id]), 'expired');
    sse.send({ type: 'error', error: { error: 'not_found', message: 'That request expired. Ask again if you still want it.' } });
    return null;
  }

  const runtime = getConnectorRuntime();
  const bindings = await offeredTools(ctx, runtime, provider, user.id, false, sse.signal);
  const env: LoopEnv = { ctx, sse, userId: user.id, noteId: turn.noteId, messageId: turn.messageId, provider, runtime, bindings, ghost: false };
  const all = listChat(ctx, user.id, turn.noteId);
  const at = all.findIndex((m) => m.id === turn.userMessageId);
  const meta: TurnMeta = {
    user, noteId: turn.noteId, messageId: turn.messageId, userMessageId: turn.userMessageId, userText: turn.userText,
    webOn: turn.webOn, ghost: false, isNew: false, earlier: at === -1 ? [] : all.slice(Math.max(0, at - HISTORY_MESSAGES), at),
  };
  const state: LoopState = turn;
  const approval = state.approvals.find((a) => a.callId === call.id);
  const info: CallInfo = {
    callId: call.id, connectionId: call.connection_id, connectorId: call.connector_id,
    connectorName: approval?.connectorName ?? call.connector_id, toolName: call.tool_name, effect: call.effect,
    reviewed: !!call.reviewed, argsJson: call.args_json,
  };

  let outcome: LoopOutcome;
  try {
    if (call.status === 'approved') {
      const args = parseToolArgs(call.args_json) ?? {};
      const result = await callConnector(env, { connectionId: call.connection_id, toolName: call.tool_name }, args);
      finishToolCall(ctx, call.id, result.ok ? 'done' : 'error', result.text ?? '');
      recordCallResult(env, state, info, turn.pausedToolCallId, { kind: 'ran', result });
    } else {
      recordCallResult(env, state, info, turn.pausedToolCallId, { kind: 'denied' });
    }
    outcome = (await processQueue(env, state)) ?? (await runRounds(env, state));
  } catch (e) {
    return turnFailed(ctx, sse, meta, state, provider, e);
  }
  return settleTurn(ctx, sse, meta, state, outcome);
}
