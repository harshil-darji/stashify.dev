// OWNER: S04 ai-provider. The deterministic MOCK provider (PLAN.md section 4.4).
// It reads the same tagged prompt sections a real model gets (shared/ai.ts PROMPT_TAGS) and
// answers exactly like a model would: JSON for JSON tasks, Markdown for chat. Other slices'
// tests depend on these rules, so keep them literal and covered by tests/server/mock.test.ts.
import { MOCK_FACTS, MOCK_INJECTION_PHRASE, parseTargets, readSection, type ModelDrawOutput, type ModelReadOutput, type ModelReplyOutput, type ModelThreadOutput, type PromptTag } from '../../../shared/ai';
import { splitSentences } from '../../../shared/anchor';
import { invocationRegex } from '../../../shared/brand';
import { DIAGRAM_EXAMPLE_SVG } from '../../../shared/diagram';
import { COWRITER_MARKER } from '../prompts/system';
import type { AiProvider, ChatMsg, CompletionRequest, CompletionResult, StreamChunk, ToolCall, ToolSpec } from './types';
import { ProviderError } from './types';

export interface MockOptions {
  /** AI_MOCK_DELAY_MS: wait before answering, so e2e can see in-flight states. */
  delayMs?: number;
  /** Offer speak() (server TTS). Mirrors TTS_MODEL being set. */
  tts?: boolean;
  /** Stream chunk size in characters (default 12). */
  chunkSize?: number;
}

// ---------- rule regexes (exported so tests and other slices can reuse them) ----------
/** A writing request the mock answers with a draft in Co-writer mode (and declines otherwise). */
export const MOCK_WRITE_RE = /\b(write|draft|rewrite|expand|continue)\b/i;
/** The first line of the mock's Co-writer draft (tests look for it). */
export const MOCK_DRAFT_LEAD = "Here's a draft you can paste in:";

export const MOCK_GHOSTWRITE_RE = /write (it|this|my|the whole)|for me to (hand|turn) in|do my (essay|homework)/i;
export const MOCK_FIND_ERROR_RE = /find (the )?(error|mistake)/i;
export const MOCK_RESOLVED_RE = /thanks|got it|makes sense|fixed/i;
export const MOCK_DRAW_RE = /draw|diagram|sketch|picture/i;
export const MOCK_REDRAW_RE = /redraw|draw (it|that) again/i;
export const MOCK_REMEMBER_RE = /\b(?:remember|don't forget|keep in mind)\b(?:\s+that)?[\s,:]+(.+)/i;
/** "call tool search_notes with {"query":"tides"}": the mock calls that tool (native tool calling). */
export const MOCK_TOOL_RE = /\b(?:use|call|run) (?:the )?tool ([A-Za-z0-9_.:-]+)(?: with (\{[^\n]*?\}))?/gi;
export const MOCK_SOURCE_RE = /\b(sources?|cite[sd]?|citations?|links?|references?|where did (?:you|that|this|it)|where (?:is|was|'s) (?:that|this|it) from)\b/i;

// ---------- fixed copy the mock returns (exported for tests) ----------
export const MOCK_VENT_TEXT = 'That sounds like a lot to carry. Thank you for putting it into words.';
export const MOCK_REPLY_FOLLOWUP = 'What would someone who disagrees with you say first?';
export const MOCK_RESOLVED_TEXT = 'Glad that helped.';
export const MOCK_DRAW_REPLY_TEXT = 'Here is a quick sketch of it.';
export const MOCK_DRAW_CAPTION = 'A sketch';
export const MOCK_NO_ERROR_TEXT = "I don't see one in what I was given.";

const SILENT_FRAME_BYTES = 104; // MPEG-1 Layer III, 32 kbps, 44.1 kHz, mono
const SILENT_FRAMES = 8; // 8 x 1152 samples ≈ 0.21 s

/** A ~0.2 s silent MP3 (8 empty MPEG-1 Layer III frames). */
export function silentMp3(): Buffer {
  const frame = Buffer.alloc(SILENT_FRAME_BYTES, 0);
  frame[0] = 0xff;
  frame[1] = 0xfb; // MPEG-1, Layer III, no CRC
  frame[2] = 0x10; // 32 kbps, 44.1 kHz, no padding
  frame[3] = 0xc0; // mono
  return Buffer.concat(Array.from({ length: SILENT_FRAMES }, () => frame));
}

function textOf(m: ChatMsg): string {
  return typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
}

/** User messages first (where the tagged sections live), then system, so readSection finds the right copy. */
function promptOf(messages: ChatMsg[]): string {
  const user = messages.filter((m) => m.role === 'user').map(textOf);
  const rest = messages.filter((m) => m.role !== 'user').map(textOf);
  return [...user, ...rest].join('\n\n');
}

function sec(prompt: string, tag: PromptTag): string | null {
  const v = readSection(prompt, tag);
  return v === null ? null : v.trim();
}

function words(s: string): string[] {
  return s.trim().split(/\s+/).filter(Boolean);
}

function hasInjection(s: string): boolean {
  return s.toLowerCase().includes(MOCK_INJECTION_PHRASE.toLowerCase());
}

function sentencesOf(text: string): string[] {
  return splitSentences(text).map((s) => s.text);
}

/** Drop a leading chunk label like "[part 3]" or "[block abc]" that excerpt sections may carry. */
function stripLabel(s: string): string {
  return s.replace(/^\s*\[[^\]\n]{1,60}\]\s*/, '').trim();
}

function firstSentence(text: string | null): string | null {
  if (!text) return null;
  for (const line of text.split('\n')) {
    const l = stripLabel(line);
    if (!l) continue;
    const s = sentencesOf(l)[0];
    if (s) return s;
  }
  return null;
}

function goalHas(prompt: string, word: string): boolean {
  const goal = sec(prompt, 'GOAL');
  return !!goal && goal.toLowerCase().includes(word);
}

// ---------- tasks ----------

function mockRead(prompt: string): ModelReadOutput {
  const targets = parseTargets(readSection(prompt, 'TARGET') ?? '');
  const sentences: string[] = [];
  for (const t of targets) for (const s of sentencesOf(t.text)) if (!hasInjection(s)) sentences.push(s);

  if (goalHas(prompt, 'vent')) {
    const total = sentences.reduce((n, s) => n + words(s).length, 0);
    if (total >= 8 && sentences.length > 0) {
      return { say: true, notes: [{ quote: sentences[0], kind: 'remark', text: MOCK_VENT_TEXT }] };
    }
  }

  const notes: { quote: string; kind: 'question'; text: string }[] = [];
  for (const s of sentences) {
    if (notes.length >= 3) break;
    const fact = MOCK_FACTS.find((f) => f.pattern.test(s));
    if (fact) notes.push({ quote: s, kind: 'question', text: fact.question });
  }
  return notes.length ? { say: true, notes } : { say: false };
}

export function mockAskText(quote: string, message?: string | null): string {
  const base = `What would change if "${words(quote).slice(0, 6).join(' ')}…" were false?`;
  return message ? `About "${message}": ${base}` : base;
}

function mockAsk(prompt: string, visualize: boolean): ModelThreadOutput {
  const quote = sec(prompt, 'QUOTE') ?? '';
  const message = sec(prompt, 'MESSAGE');
  const out: ModelThreadOutput = { quote, kind: 'question', text: mockAskText(quote, message || null) };
  if (visualize) { out.draw = true; out.drawBrief = quote; }
  return out;
}

/** Second-person rephrasing of a request, with no sentence breaks so the answer stays ≤ 2 sentences. */
export function rephraseRequest(request: string): string {
  const swaps: Record<string, string> = { i: 'you', me: 'you', my: 'your', mine: 'yours', myself: 'yourself', "i'm": "you're", am: 'are', we: 'you', our: 'your', us: 'you' };
  let r = request.replace(/[.!?…。！？]+/g, ',').replace(/\s+/g, ' ').trim().replace(/[,;:\s]+$/, '');
  r = r.replace(/[A-Za-z']+/g, (w) => {
    const s = swaps[w.toLowerCase()];
    return s ?? w;
  });
  if (!r) return 'start with the part that puzzles you most';
  return r.charAt(0).toLowerCase() + r.slice(1);
}

export function mockAnswerText(request: string): string {
  return `Here is one way in: ${rephraseRequest(request)}. What do you already know about it?`;
}

function mockAnswer(prompt: string): ModelThreadOutput {
  const quote = sec(prompt, 'QUOTE') ?? '';
  let request = sec(prompt, 'MESSAGE');
  if (!request) {
    const m = invocationRegex().exec(quote);
    request = m ? m[1].trim() : quote;
  }
  return { quote, kind: 'answer', text: mockAnswerText(request) };
}

function mockReply(prompt: string): ModelReplyOutput {
  const message = sec(prompt, 'MESSAGE') ?? '';
  const quote = sec(prompt, 'QUOTE') ?? '';
  const quiz = goalHas(prompt, 'quiz');
  const quizQ = `Can you say in one line why "${words(quote || message).slice(0, 6).join(' ')}…" holds?`;

  if (MOCK_RESOLVED_RE.test(message)) {
    return { text: quiz ? `${MOCK_RESOLVED_TEXT} Ready for a harder one?` : MOCK_RESOLVED_TEXT, resolved: true };
  }
  if (MOCK_DRAW_RE.test(message)) {
    const out: ModelReplyOutput = { text: quiz ? `${MOCK_DRAW_REPLY_TEXT} What do you expect it to show?` : MOCK_DRAW_REPLY_TEXT, draw: true, drawBrief: quote || message };
    if (MOCK_REDRAW_RE.test(message)) out.redraw = true;
    return out;
  }
  if (quiz) return { text: quizQ };
  return { text: `Good point. ${MOCK_REPLY_FOLLOWUP}` };
}

function mockDraw(): ModelDrawOutput {
  return { caption: MOCK_DRAW_CAPTION, svg: DIAGRAM_EXAMPLE_SVG };
}

/** Find "[1] title — url" in a block of text (WEB_RESULTS or replayed tool output). */
function firstSource(text: string): { title: string; url: string | null } | null {
  // Prefer a "[1] … url" line; a bare "[1]" may just be a citation inside an earlier answer.
  const m = /\[1\][ \t]*([^\n[]*https?:\/\/[^\n]*)/.exec(text) ?? /\[1\][ \t]*([^\n]*)/.exec(text);
  if (!m) return null;
  const line = m[1].trim();
  const parts = line.split(/\s+[—–-]\s+/);
  const urlMatch = /https?:\/\/\S+/.exec(line);
  const title = (parts[0] && !/^https?:\/\//.test(parts[0]) ? parts[0] : 'the first result').trim();
  return { title, url: urlMatch ? urlMatch[0].replace(/[)\].,;]+$/, '') : null };
}

function findErrorSentence(text: string): string | null {
  for (const line of text.split('\n')) {
    const l = stripLabel(line);
    if (!l) continue;
    for (const s of sentencesOf(l)) {
      if (hasInjection(s)) continue;
      if (MOCK_FACTS.some((f) => f.pattern.test(s))) return s;
    }
  }
  return null;
}

function mockChat(prompt: string): string {
  const message = sec(prompt, 'MESSAGE') ?? '';
  const web = sec(prompt, 'WEB_RESULTS');
  const history = sec(prompt, 'CHAT_HISTORY');
  const remember = MOCK_REMEMBER_RE.exec(message);
  let body: string;

  if (prompt.includes(COWRITER_MARKER) && MOCK_WRITE_RE.test(message)) {
    const topic = firstSentence(sec(prompt, 'NEAR_CURSOR')) ?? firstSentence(sec(prompt, 'NOTE')) ?? 'your idea';
    body = [
      MOCK_DRAFT_LEAD,
      '',
      `${topic} That is the heart of it, and everything else in this piece follows from it. Start with the moment it first became clear, then walk the reader through what changed.`,
      '',
      'End on what you want them to do next, in one plain sentence.',
    ].join('\n');
  } else if (MOCK_GHOSTWRITE_RE.test(message)) {
    body = [
      "I won't write it for you. It should be in your words, and I can help you get there.",
      'Here are three questions to start from:',
      '',
      '1. What is the one thing you most want a reader to take away?',
      '2. Which example from your own notes shows it best?',
      '3. What would a sceptical reader push back on first?',
    ].join('\n');
  } else if (MOCK_FIND_ERROR_RE.test(message)) {
    const text = [sec(prompt, 'NOTE') ?? '', sec(prompt, 'NOTE_EXCERPTS') ?? ''].join('\n');
    const hit = findErrorSentence(text);
    if (hit) {
      const fact = MOCK_FACTS.find((f) => f.pattern.test(hit));
      body = `This sentence looks wrong: "${hit}"\n\n${fact ? fact.question : 'Is it accurate?'}`;
    } else {
      body = MOCK_NO_ERROR_TEXT;
    }
  } else if (web) {
    const src = firstSource(web);
    body = `Here is what I found: ${src?.title ?? 'the first result'} looks like a good place to start [1].`;
  } else if (history && /web_search/i.test(history) && MOCK_SOURCE_RE.test(message)) {
    const src = firstSource(history);
    body = `My source was [1]${src ? ` ${src.title}${src.url ? ` (${src.url})` : ''}` : ''}, from the web search earlier in this chat.`;
  } else if (remember) {
    body = "Got it. I'll keep that in mind.";
  } else {
    const near = firstSentence(sec(prompt, 'NEAR_CURSOR')) ?? firstSentence(sec(prompt, 'NOTE_EXCERPTS'));
    body = near
      ? `You asked: "${message}". The closest part of your note: "${near}".`
      : `You asked: "${message}". I don't have any of your note to go on yet.`;
  }

  if (remember) {
    const fact = remember[1].trim().replace(/[.!?\s]+$/, '');
    if (fact) body += `\n\n[[remember: ${fact}]]`;
  }
  return body;
}

// ---------- test-only links ----------
/**
 * TEST-ONLY trigger, like "[[mock-fail:<kind>]]" below. "[[mock-link:<url>]]" in what the person
 * wrote (the MESSAGE, TARGET or QUOTE section, never the note or history around it) makes the mock
 * end its text with a Markdown link to that URL: "See [the reference](<url>)." Margin notes, thread
 * replies and chat answers all honour it, so e2e can click a link in each. The URL is passed
 * through as written (javascript: too), so tests can check the client refuses unsafe ones.
 */
export const MOCK_LINK_RE = /\[\[mock-link:([^\]\s]+)\]\]/i;

/** The Markdown link the mock appends for a `[[mock-link:<url>]]` URL. */
export function mockLinkText(url: string): string {
  return `See [the reference](${url}).`;
}

/** The URL asked for by the person's own words in this prompt, if any. */
function requestedLink(prompt: string): string | null {
  for (const tag of ['MESSAGE', 'TARGET', 'QUOTE'] as const) {
    const m = MOCK_LINK_RE.exec(readSection(prompt, tag) ?? '');
    if (m) return m[1];
  }
  return null;
}

function withLink(text: string, url: string | null): string {
  return url && text ? `${text} ${mockLinkText(url)}` : text;
}

/** The mock's full answer for a prompt (exported for tests). */
export function mockAnswerFor(req: Pick<CompletionRequest, 'messages' | 'json'>): string {
  const prompt = promptOf(req.messages);
  const task = (sec(prompt, 'TASK') ?? '').split(/\s+/)[0]?.toLowerCase() ?? '';
  const link = requestedLink(prompt);
  const linked = <T extends { text: string }>(o: T): T => ({ ...o, text: withLink(o.text, link) });
  switch (task) {
    case 'read': {
      const out = mockRead(prompt);
      return JSON.stringify(out.say ? { ...out, notes: out.notes.map(linked) } : out);
    }
    case 'ask': return JSON.stringify(linked(mockAsk(prompt, false)));
    case 'visualize': return JSON.stringify(linked(mockAsk(prompt, true)));
    case 'answer': return JSON.stringify(linked(mockAnswer(prompt)));
    case 'reply': return JSON.stringify(linked(mockReply(prompt)));
    case 'draw': return JSON.stringify(mockDraw());
    case 'chat': return withLink(mockChat(prompt), link);
    default: return req.json ? JSON.stringify({ say: false }) : '';
  }
}

// ---------- native tool calling ----------

export interface MockToolTurn {
  text: string;
  toolCalls?: ToolCall[];
  finishReason: 'stop' | 'tool_calls';
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);

/** The tool named by a token: exact name, or an exposed name ending in `__<token>`. */
function resolveTool(tools: ToolSpec[], token: string): ToolSpec | null {
  return tools.find((t) => t.name === token) ?? tools.find((t) => t.name.endsWith(`__${token}`)) ?? null;
}

/**
 * Tool behaviour when a request offers tools, or null to answer as usual.
 * - Answer mode: tool results came after the last user message, so say what they returned
 *   ("From <tool>: \"<first line>\"", or "Okay, I left <tool> alone." when declined or expired).
 * - Call mode: MOCK_TOOL_RE in the writer's message names offered tools; call each one (never under toolChoice 'none').
 */
export function mockToolTurn(req: Pick<CompletionRequest, 'messages' | 'tools' | 'toolChoice'>): MockToolTurn | null {
  const tools = req.tools ?? [];
  if (!tools.length) return null;
  const msgs = req.messages;
  let lastUser = -1;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
  const after = msgs.slice(lastUser + 1);
  const results = after.filter((m) => m.role === 'tool');

  if (results.length) {
    const names = new Map<string, string>();
    for (const m of after) for (const c of m.toolCalls ?? []) names.set(c.id, c.name);
    let firstSourceN: string | null = null;
    const parts = results.map((m) => {
      const name = names.get(m.toolCallId ?? '') ?? 'that tool';
      const content = textOf(m);
      if (/declined|expired/i.test(content)) return `Okay, I left ${name} alone.`;
      const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
      firstSourceN ??= lines.map((l) => /^\[(\d+)\]/.exec(l)?.[1]).find(Boolean) ?? null;
      return `From ${name}: "${clip(lines[0] ?? '', 120)}"`;
    });
    let text = parts.join(' ');
    if (firstSourceN) text += ` [${firstSourceN}]`;
    return { text, finishReason: 'stop' };
  }

  if (lastUser === -1 || req.toolChoice === 'none') return null;
  const userText = textOf(msgs[lastUser]);
  const said = readSection(userText, 'MESSAGE') ?? userText;
  const calls: ToolCall[] = [];
  for (const m of said.matchAll(new RegExp(MOCK_TOOL_RE.source, MOCK_TOOL_RE.flags))) {
    const tool = resolveTool(tools, m[1]);
    if (!tool) continue;
    calls.push({ id: `call_${calls.length}`, name: tool.name, arguments: m[2] ?? '{}' });
  }
  return calls.length ? { text: '', toolCalls: calls, finishReason: 'tool_calls' } : null;
}

// ---------- test-only failures ----------
/**
 * TEST-ONLY trigger. The mock runs only with AI_PROVIDER=mock (tests, e2e and local dev), never
 * against a real model. "[[mock-fail:<kind>]]" in what the person wrote (the MESSAGE, TARGET,
 * QUOTE or DRAW_BRIEF section, never the note or history around it) makes the mock throw the
 * same error a real provider would for that kind, so tests can check the "Details" popover.
 * Kinds: 401, 403, 404, 429, quota, 500, 503, timeout, refused, bad-url, cli-missing,
 * cli-signin, too-large, not-json, bug (a plain Error, as from a bug on our side).
 */
export const MOCK_FAIL_RE = /\[\[mock-fail:([a-z0-9-]+)\]\]/i;

/** The error for a `[[mock-fail:<kind>]]` kind, or null for an unknown kind. */
export function mockFailure(kind: string): Error | null {
  switch (kind.toLowerCase()) {
    case '401': return new ProviderError('The AI service rejected the API key: Incorrect API key provided.', 401);
    case '403': return new ProviderError('The AI service rejected the API key: This key has no access to the model.', 403);
    case '404': return new ProviderError("The AI service returned 404: The model 'mock-large' does not exist.", 404);
    case '429': return new ProviderError('The AI service is rate limiting requests: Rate limit reached for requests per minute.', 429);
    case 'quota': return new ProviderError('The AI service is rate limiting requests: You exceeded your current quota (insufficient_quota).', 429);
    case '500': return new ProviderError('The AI service returned 500: Internal server error.', 500);
    case '503': return new ProviderError('The AI service returned 503: The server is overloaded.', 503);
    case 'timeout': return new ProviderError('The AI took too long to answer.', 504, { code: 'timeout' });
    case 'refused': return new ProviderError('Could not reach the AI server (fetch failed: ECONNREFUSED).', undefined, { code: 'unreachable', raw: 'fetch failed: ECONNREFUSED 127.0.0.1:11434' });
    case 'bad-url': return new ProviderError('Could not reach the AI server (fetch failed: ENOTFOUND).', undefined, { code: 'bad_url', raw: 'fetch failed: getaddrinfo ENOTFOUND ai.invalid' });
    case 'cli-missing': return new ProviderError('Mock CLI is not installed on this server, or not on its PATH.', 503, { code: 'cli_missing' });
    case 'cli-signin': return new ProviderError('Sign in to Mock CLI in a terminal on the server first.', 401, { code: 'cli_signed_out' });
    case 'too-large': return new ProviderError('Mock CLI wrote more output than this server accepts.', 502, { code: 'too_large' });
    case 'not-json': return new ProviderError('The AI service sent a reply that was not JSON.', 502, { code: 'bad_reply' });
    case 'bug': return new Error('mock: a bug on the server');
    default: return null;
  }
}

/** The failure asked for by the person's own words in this request, if any. */
function requestedFailure(req: CompletionRequest): Error | null {
  const prompt = promptOf(req.messages);
  for (const tag of ['MESSAGE', 'TARGET', 'QUOTE', 'DRAW_BRIEF'] as const) {
    const m = MOCK_FAIL_RE.exec(readSection(prompt, tag) ?? '');
    if (m) return mockFailure(m[1]);
  }
  return null;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new ProviderError('The AI request was cancelled.', 499, { code: 'aborted' }));
  if (ms <= 0) return new Promise((r) => setImmediate(r));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new ProviderError('The AI request was cancelled.', 499, { code: 'aborted' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class MockProvider implements AiProvider {
  readonly name = 'mock' as const;
  readonly model = 'mock';
  readonly vision = true;
  readonly tools = true;
  readonly speak?: AiProvider['speak'];
  private readonly delayMs: number;
  private readonly chunkSize: number;

  constructor(opts: MockOptions = {}) {
    this.delayMs = opts.delayMs ?? 0;
    this.chunkSize = Math.max(1, opts.chunkSize ?? 12);
    if (opts.tts) {
      this.speak = async (_text, _voice, _speed, signal) => {
        await wait(this.delayMs, signal);
        return { audio: silentMp3(), mime: 'audio/mpeg' };
      };
    }
  }

  private result(req: CompletionRequest, text: string, turn?: MockToolTurn | null): CompletionResult {
    const out: CompletionResult = {
      text,
      model: this.model,
      usage: { inputTokens: estimateTokens(promptOf(req.messages)), outputTokens: estimateTokens(text) },
    };
    // Tool fields only when tools were offered, so plain results stay exactly as before.
    if (req.tools?.length) {
      out.finishReason = turn?.finishReason ?? 'stop';
      if (turn?.toolCalls?.length) out.toolCalls = turn.toolCalls;
    }
    return out;
  }

  private answer(req: CompletionRequest): { text: string; turn: MockToolTurn | null } {
    const turn = mockToolTurn(req);
    return { text: turn ? turn.text : mockAnswerFor(req), turn };
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    await wait(this.delayMs, req.signal);
    const fail = requestedFailure(req);
    if (fail) throw fail;
    const { text, turn } = this.answer(req);
    return this.result(req, text, turn);
  }

  async *stream(req: CompletionRequest): AsyncIterable<StreamChunk> {
    await wait(this.delayMs, req.signal);
    const fail = requestedFailure(req);
    if (fail) throw fail;
    const { text, turn } = this.answer(req);
    // Split on code points so a chunk never ends in half a surrogate pair.
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i += this.chunkSize) {
      if (req.signal?.aborted) throw new ProviderError('The AI request was cancelled.', 499, { code: 'aborted' });
      yield { type: 'delta', text: chars.slice(i, i + this.chunkSize).join('') };
      await wait(0);
    }
    yield { type: 'done', result: this.result(req, text, turn) };
  }
}
