// OWNER: Slice C. The side chat's tool loop. A round streams the model with the writer's app
// tools offered; text streams as usual, and tool calls run in order:
//   - unknown tools and bad JSON get an error back,
//   - reads on reviewed apps run at once,
//   - anything else (writes, deletes, every tool of an unreviewed app) pauses the turn on an
//     approval bound to a hash of the exact arguments.
// Rounds repeat up to MAX_TOOL_ROUNDS, then one last round with toolChoice 'none'.
import type { Ctx } from '../../lib/http';
import type { SseWriter } from '../../lib/sse';
import type { AiProvider, CompletionRequest, CompletionResult } from '../provider/types';
import {
  MAX_CALLS_PER_ROUND, MAX_TOOL_ROUNDS, TOOL_RESULT_MODEL_CHARS, type ToolApproval, type ToolEffect,
} from '../../../shared/connectors';
import type { Source, ToolResult } from '../../../shared/types';
import { needsApproval, type ChatToolBinding, type ConnectorCallResult, type ConnectorRuntime } from '../../connectors/contract';
import {
  DECLINED_TEXT, approvalFromRow, finishToolCall, insertToolCall, parseToolArgs, type LoopState,
} from './approvals';
import { safeStreamLength } from './prompt';
import { redactSecrets } from '../provider/openai';

export const TOOLS_UNSUPPORTED_TEXT = "Your AI model can't use connected apps, so this answer doesn't use them.";
export const UNKNOWN_TOOL_TEXT = 'Error: unknown tool';
export const BAD_ARGS_TEXT = 'Error: arguments were not valid JSON';
export const SKIPPED_TEXT = 'Skipped: too many calls at once';
const CALL_FAILED_TEXT = 'The app call failed.';
const MAX_SOURCES_PER_CALL = 10;

export interface LoopEnv {
  ctx: Ctx;
  sse: SseWriter;
  userId: string;
  noteId: string;
  /** The AI chat message this turn writes. */
  messageId: string;
  provider: AiProvider;
  runtime: ConnectorRuntime;
  /** Tools offered this turn ([] = a plain answer, exactly as before). */
  bindings: ChatToolBinding[];
  /** Ghostwriting request: nothing streams until the guard has seen the whole answer. */
  ghost: boolean;
}

export type LoopOutcome =
  | { kind: 'finished' }
  | { kind: 'paused'; callId: string; toolCallId: string }
  | { kind: 'closed' };

/** What a call ran as, for its ToolResult and approval. */
export interface CallInfo {
  callId: string;
  connectionId: string;
  connectorId: string;
  connectorName: string;
  toolName: string;
  effect: ToolEffect;
  reviewed: boolean;
  argsJson: string;
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);

/** Joins a new round's text to what came before, a blank line apart. */
function joinBody(before: string, round: string): string {
  const next = round.replace(/^\s+/, '');
  if (!next) return before;
  if (!before.trim()) return next;
  return `${before.replace(/\s+$/, '')}\n\n${next}`;
}

function highestSource(state: LoopState): number {
  return state.sources.reduce((m, s) => Math.max(m, s.n), state.sourceOffset);
}

function setApprovalStatus(state: LoopState, callId: string, status: ToolApproval['status']): void {
  state.approvals = state.approvals.map((a) => (a.callId === callId ? { ...a, status } : a));
}

/** Streams one model round, showing text as it is safe to (see safeStreamLength). */
async function streamRound(env: LoopEnv, state: LoopState, req: CompletionRequest): Promise<{ result: CompletionResult; text: string } | null> {
  const before = state.body;
  let text = '';
  let result: CompletionResult | null = null;
  for await (const ch of env.provider.stream(req)) {
    if (env.sse.closed) break;
    if (ch.type === 'delta') {
      text += ch.text;
      state.body = joinBody(before, text);
      if (env.ghost) continue;
      const safe = safeStreamLength(state.body);
      if (safe > state.shown) {
        env.sse.send({ type: 'delta', text: state.body.slice(state.shown, safe) });
        state.shown = safe;
      }
    } else {
      result = ch.result;
    }
  }
  if (env.sse.closed || !result) return null;
  state.usage = {
    inputTokens: state.usage.inputTokens + result.usage.inputTokens,
    outputTokens: state.usage.outputTokens + result.usage.outputTokens,
  };
  return { result, text };
}

function pushToolMessage(state: LoopState, toolCallId: string, content: string): void {
  state.messages.push({ role: 'tool', toolCallId, content });
}

/**
 * Records a finished app call: numbered sources, the model-visible output, the ToolResult kept in
 * history, and the tool message the model reads next. Sends `tool` and `sources`.
 */
export function recordCallResult(env: LoopEnv, state: LoopState, info: CallInfo, toolCallId: string, outcome:
  | { kind: 'ran'; result: ConnectorCallResult }
  | { kind: 'denied' }
  | { kind: 'expired'; text: string }): void {
  let output: string;
  let status: NonNullable<ToolResult['connector']>['status'];
  let sources: Source[] = [];
  if (outcome.kind === 'ran') {
    const r = outcome.result;
    status = r.ok ? 'ok' : 'error';
    const start = highestSource(state);
    sources = r.sources
      .filter((s) => typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
      .slice(0, MAX_SOURCES_PER_CALL)
      .map((s, i) => ({ n: start + i + 1, url: s.url, title: (s.title || s.url).slice(0, 300), ...(s.snippet ? { snippet: s.snippet.slice(0, 500) } : {}) }));
    const text = (r.text ?? '').trim();
    output = clip(r.ok ? text || '(no output)' : `Error: ${text || CALL_FAILED_TEXT}`, TOOL_RESULT_MODEL_CHARS);
    if (sources.length) output += `\n\nSources:\n${sources.map((s) => `[${s.n}] ${s.title} (${s.url})`).join('\n')}`;
    setApprovalStatus(state, info.callId, r.ok ? 'done' : 'error');
  } else if (outcome.kind === 'denied') {
    status = 'denied';
    output = DECLINED_TEXT;
    setApprovalStatus(state, info.callId, 'denied');
  } else {
    status = 'expired';
    output = outcome.text;
    setApprovalStatus(state, info.callId, 'expired');
  }
  const tr: ToolResult = {
    tool: 'connector',
    input: clip(info.argsJson, 500),
    output,
    at: env.ctx.now(),
    connector: {
      connectorId: info.connectorId,
      connectionId: info.connectionId,
      name: info.connectorName,
      toolName: info.toolName,
      effect: info.effect,
      reviewed: info.reviewed,
      callId: info.callId,
      status,
    },
  };
  state.toolResults.push(tr);
  env.sse.send({ type: 'tool', result: tr });
  if (sources.length) {
    state.sources.push(...sources);
    env.sse.send({ type: 'sources', sources });
  }
  pushToolMessage(state, toolCallId, output);
}

/** Runs one app call through the runtime. Never throws: failures come back as ok:false. */
export async function callConnector(env: LoopEnv, call: { connectionId: string; toolName: string }, args: Record<string, unknown>): Promise<ConnectorCallResult> {
  try {
    return await env.runtime.callTool(env.ctx, env.userId, call, args, { signal: env.sse.signal });
  } catch (e) {
    console.error('[chat] app call failed:', redactSecrets(e instanceof Error ? e.message : String(e)));
    return { ok: false, text: CALL_FAILED_TEXT, sources: [] };
  }
}

/** Works through the queued calls in order. Returns a pause (or close) when one stops the turn. */
export async function processQueue(env: LoopEnv, state: LoopState): Promise<LoopOutcome | null> {
  while (state.queue.length) {
    if (env.sse.closed) return { kind: 'closed' };
    const item = state.queue.shift()!;
    const binding = env.bindings.find((b) => b.exposedName === item.name);
    if (!binding) { pushToolMessage(state, item.toolCallId, UNKNOWN_TOOL_TEXT); continue; }
    const args = parseToolArgs(item.arguments);
    if (!args) { pushToolMessage(state, item.toolCallId, BAD_ARGS_TEXT); continue; }

    if (!needsApproval(binding)) {
      const row = insertToolCall(env.ctx, { userId: env.userId, noteId: env.noteId, messageId: env.messageId, binding, args, status: 'auto' });
      const result = await callConnector(env, { connectionId: binding.connectionId, toolName: binding.toolName }, args);
      finishToolCall(env.ctx, row.id, result.ok ? 'done' : 'error', result.text ?? '');
      recordCallResult(env, state, infoOf(row.id, binding, row.args_json), item.toolCallId, { kind: 'ran', result });
      continue;
    }

    const row = insertToolCall(env.ctx, { userId: env.userId, noteId: env.noteId, messageId: env.messageId, binding, args, status: 'pending' });
    const approval = approvalFromRow(row, binding.connectorName);
    state.approvals.push(approval);
    env.sse.send({ type: 'approval', approval });
    return { kind: 'paused', callId: row.id, toolCallId: item.toolCallId };
  }
  return null;
}

function infoOf(callId: string, b: ChatToolBinding, argsJson: string): CallInfo {
  return {
    callId, connectionId: b.connectionId, connectorId: b.connectorId, connectorName: b.connectorName,
    toolName: b.toolName, effect: b.effect, reviewed: b.reviewed, argsJson,
  };
}

/** Model rounds until an answer without calls, a pause, or the client leaving. Throws ProviderError. */
export async function runRounds(env: LoopEnv, state: LoopState): Promise<LoopOutcome> {
  const specs = env.bindings.map((b) => b.spec);
  for (;;) {
    const offer = specs.length > 0;
    const last = state.round >= MAX_TOOL_ROUNDS;
    const req: CompletionRequest = { messages: state.messages, json: false, maxTokens: 1400, temperature: 0.5, signal: env.sse.signal };
    if (offer) { req.tools = specs; req.toolChoice = last ? 'none' : 'auto'; }
    const r = await streamRound(env, state, req);
    if (!r) return { kind: 'closed' };
    state.round++;
    const { result } = r;
    if (offer && result.toolsUnsupported && !state.unsupportedNoted) {
      state.unsupportedNoted = true;
      const tr: ToolResult = { tool: 'connector', input: '', output: TOOLS_UNSUPPORTED_TEXT, at: env.ctx.now() };
      state.toolResults.push(tr);
      env.sse.send({ type: 'tool', result: tr });
    }
    const calls = result.toolCalls ?? [];
    if (!offer || last || result.toolsUnsupported || result.finishReason !== 'tool_calls' || !calls.length) return { kind: 'finished' };

    state.messages.push({ role: 'assistant', content: r.text, toolCalls: calls });
    for (const extra of calls.slice(MAX_CALLS_PER_ROUND)) pushToolMessage(state, extra.id, SKIPPED_TEXT);
    state.queue = calls.slice(0, MAX_CALLS_PER_ROUND).map((c) => ({ toolCallId: c.id, name: c.name, arguments: c.arguments }));
    const stop = await processQueue(env, state);
    if (stop) return stop;
  }
}
