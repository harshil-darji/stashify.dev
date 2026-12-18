// OWNER: planner contract. Frozen except: builders may ADD optional fields (report it).
// Three layers live here:
//   1. Client <-> server AI request/response types (POST /api/ai, chat SSE).
//   2. Model-facing output JSON shapes (what the LLM must return, validated by the server).
//   3. Prompt section tags shared by prompt builders (S05/S11) and the MOCK provider (S04),
//      so the mock can read the same prompts a real model receives.

import type { ID, Source, Thought, ThoughtKind, ChatMessage, ToolResult, UsageInfo, Memory } from './types';
import type { ToolApproval } from './connectors';
import type { AiErrorDetail } from './aiError';

// ============ 1. client <-> server ============

export type AiTask = 'read' | 'ask' | 'answer' | 'reply' | 'visualize' | 'draw';

/** A changed top-level block sent for reading. */
export interface TargetBlock {
  blockId: string;
  text: string;
}

interface AiBase {
  noteId: ID;
  /** Client-generated; echoed back. Used to drop stale responses. */
  requestId: string;
  /** IANA zone, so "today" in prompts is the user's today. */
  timeZone?: string;
  /** Asset ids of images that appear in (or near) the target; sent to vision models. */
  imageIds?: ID[];
  /** Override the note's web toggle for this call. */
  web?: boolean;
  /** For ask/answer/reply: stream the reply text as SSE (see AiStreamEvent). */
  stream?: boolean;
}

/** Read-along: the changed blocks plus the whole note. */
export interface ReadRequest extends AiBase {
  task: 'read';
  title: string;
  /** Whole note as plain text, blocks separated by a blank line. Server windows it if huge. */
  noteText: string;
  /** 1..MAX_TARGET_BLOCKS blocks, <= MAX_TARGET_CHARS total (client chunks long pastes). */
  targets: TargetBlock[];
}

/** Selection → "Look at this" (no message) or "Ask about this" (with message). */
export interface AskRequest extends AiBase {
  task: 'ask';
  title: string;
  noteText: string;
  quote: string;
  blockId: string | null;
  /** Client-generated id for the new thread. */
  thoughtId: ID;
  message?: string;
}

/** "<AI_CALL_NAME>, …" written in the note. */
export interface AnswerRequest extends AiBase {
  task: 'answer';
  title: string;
  noteText: string;
  /** The full invocation sentence; becomes the thread quote. */
  invocation: string;
  blockId: string | null;
  thoughtId: ID;
}

/** User replied in a thread. */
export interface ReplyRequest extends AiBase {
  task: 'reply';
  title: string;
  noteText: string;
  thoughtId: ID;
  /** Client-generated id for the user's message (the AI message id is server-generated). */
  messageId: ID;
  message: string;
}

/** Selection → "Sketch it". First returns a short text message with drawing=true; client then calls draw. */
export interface VisualizeRequest extends AiBase {
  task: 'visualize';
  title: string;
  noteText: string;
  quote: string;
  blockId: string | null;
  thoughtId: ID;
  message?: string;
}

/** Second step of a drawing: adds an AI message with `svg` to the thread. */
export interface DrawRequest extends AiBase {
  task: 'draw';
  title: string;
  noteText: string;
  thoughtId: ID;
  /** What to draw (from the reply/visualize step). */
  brief?: string;
}

export type AiRequest = ReadRequest | AskRequest | AnswerRequest | ReplyRequest | VisualizeRequest | DrawRequest;

export interface AiResponse {
  requestId: string;
  /** false = the model chose silence. Silence is a valid, uncounted answer. */
  said: boolean;
  /** New or updated threads (full objects, messages included). */
  thoughts: Thought[];
  /** reply: the model judged the thread settled. Client may auto-resolve after a beat. */
  resolved?: boolean;
  /** reply: the model wants to replace its previous drawing. */
  redraw?: boolean;
  /** The client should now call task 'draw' for thoughts[0]. */
  drawing?: boolean;
  /** Notes the server discarded (quote not found in target, over cap, etc.). For tests/telemetry. */
  dropped?: number;
  usage: UsageInfo;
  /** draw: the model failed and the thread got the calm fallback; this says why. */
  errorDetail?: AiErrorDetail;
}

/** Error bodies for /api/ai and /api/notes/:id/chat. */
export interface AiErrorBody {
  error: 'limit' | 'ai_unavailable' | 'bad_request' | 'model_error' | 'not_found';
  message: string;
  usage?: UsageInfo;
  /** model_error: what went wrong, for the "Details" popover next to `message`. */
  errorDetail?: AiErrorDetail;
}

/** SSE events. Each SSE frame is `event: <type>\ndata: <json>\n\n`. */
export type AiStreamEvent =
  | { type: 'start'; requestId: string; thoughtId?: ID; messageId: ID }
  | { type: 'delta'; text: string }
  | { type: 'tool'; result: ToolResult }
  | { type: 'sources'; sources: Source[] }
  | { type: 'memory'; memory: Memory }
  | { type: 'approval'; approval: ToolApproval }
  | { type: 'done'; response?: AiResponse; message?: ChatMessage }
  | { type: 'error'; error: AiErrorBody };

/** Side chat request: POST /api/notes/:id/chat (always SSE). */
export interface ChatRequest {
  /** Client-generated id of the user's message. */
  id: ID;
  text: string;
  /** Paragraph around the cursor, labelled as such in the prompt. */
  near?: string;
  /** Whole note text (client's current copy; may be ahead of the server). */
  noteText: string;
  title: string;
  web?: boolean;
  /** Search the user's other notes too (weakness 12). */
  workspace?: boolean;
  imageIds?: ID[];
  timeZone?: string;
}

// Limits
export const MAX_TARGET_BLOCKS = 6;
export const MAX_TARGET_CHARS = 4000;
/** Above this, the server sends a window around the target instead of the whole note. */
export const MAX_NOTE_CONTEXT_CHARS = 24000;
export const MAX_NOTES_PER_READ = 3;
export const MAX_NOTE_TEXT_CHARS = 280; // a margin note is short
export const MAX_SVG_BYTES = 60_000;

// ============ 2. model-facing output (JSON mode) ============
// The server prompts the model to answer with exactly one of these JSON objects.

export interface ModelNote {
  /** Copied verbatim from the target: the sentence (or phrase) the note is about. */
  quote: string;
  kind: Extract<ThoughtKind, 'question' | 'remark'>;
  text: string;
}

/** task=read */
export type ModelReadOutput = { say: false } | { say: true; notes: ModelNote[] };

/** task=ask | answer | visualize */
export interface ModelThreadOutput {
  quote: string;
  kind: ThoughtKind;
  text: string;
  /** Wants to follow up with a drawing. Always true for visualize. */
  draw?: boolean;
  /** Short brief for the draw step. */
  drawBrief?: string;
}

/** task=reply */
export interface ModelReplyOutput {
  text: string;
  resolved?: boolean;
  draw?: boolean;
  drawBrief?: string;
  redraw?: boolean;
}

/** task=draw */
export interface ModelDrawOutput {
  caption: string;
  /** A single <svg> element. Steps are <g data-step="1" data-caption="…">. Use CSS vars only. */
  svg: string;
}

/** Chat streams Markdown. It may cite sources as [1], [2]. A memory write is a trailing line: */
export const MEMORY_MARKER_RE = /^\s*\[\[remember:\s*(.+?)\]\]\s*$/im;

// ============ 3. prompt sections ============
// Every prompt the server sends is: system message (rules + persona + goal + memory) and
// one user message made of tagged sections. The MOCK provider parses the same sections.

export const PROMPT_TAGS = {
  task: 'TASK', // one line: read | ask | answer | reply | visualize | draw | chat
  title: 'TITLE',
  note: 'NOTE', // whole note or a window of it
  excerpts: 'NOTE_EXCERPTS', // retrieved chunks for long notes (chat)
  target: 'TARGET', // blocks to read; each prefixed with "[block <id>]"
  quote: 'QUOTE',
  near: 'NEAR_CURSOR',
  thread: 'THREAD', // prior messages, "user: …" / "ai: …"
  history: 'CHAT_HISTORY',
  message: 'MESSAGE',
  goal: 'GOAL',
  persona: 'PERSONA',
  memory: 'ABOUT_USER',
  web: 'WEB_RESULTS', // numbered [n] title — url — snippet
  workspace: 'OTHER_NOTES',
  brief: 'DRAW_BRIEF',
  existing: 'ALREADY_NOTED', // open threads on the target blocks: don't repeat them
  now: 'NOW',
} as const;
export type PromptTag = (typeof PROMPT_TAGS)[keyof typeof PROMPT_TAGS];

export function section(tag: PromptTag, body: string): string {
  return `<<<${tag}>>>\n${body}\n<<</${tag}>>>`;
}

export function readSection(prompt: string, tag: PromptTag): string | null {
  const open = `<<<${tag}>>>\n`;
  const close = `\n<<</${tag}>>>`;
  const i = prompt.indexOf(open);
  if (i === -1) return null;
  const j = prompt.indexOf(close, i + open.length);
  if (j === -1) return null;
  return prompt.slice(i + open.length, j);
}

/** Parse the TARGET section back into blocks ("[block <id>]\n<text>" separated by blank lines). */
export function formatTargets(targets: TargetBlock[]): string {
  return targets.map((t) => `[block ${t.blockId}]\n${t.text}`).join('\n\n');
}
export function parseTargets(body: string): TargetBlock[] {
  const out: TargetBlock[] = [];
  const re = /\[block ([^\]]+)\]\n([\s\S]*?)(?=\n\n\[block |$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out.push({ blockId: m[1], text: m[2] });
  return out;
}

// ============ mock provider fixtures ============
// Deterministic "planted errors". The welcome note uses the first one. Tests and e2e
// specs import these so they never hardcode copy.

export interface MockFact {
  id: string;
  /** Matches the false sentence (case-insensitive). */
  pattern: RegExp;
  /** A sentence that triggers it, for tests to type. */
  example: string;
  /** The margin question the mock returns (anchored to the matching sentence). */
  question: string;
}

export const MOCK_FACTS: MockFact[] = [
  {
    id: 'great-wall',
    pattern: /great wall[^.]*visible from the moon/i,
    example: 'The Great Wall of China is the only human structure visible from the Moon with the naked eye.',
    question: 'From about 384,000 km away, how wide would something have to be to show up? Is a wall a few metres across in that range?',
  },
  {
    id: 'binary-search',
    pattern: /binary search[^.]*\bO\(n\)/i,
    example: 'Binary search runs in O(n) time because it looks at every element once.',
    question: 'Does it look at every element? What happens to the search range after each comparison?',
  },
  {
    id: 'boiling',
    pattern: /water boils at 50/i,
    example: 'At sea level, water boils at 50 degrees Celsius.',
    question: 'What temperature does your kettle reach at sea level? Where does 50 come from?',
  },
  {
    id: 'french-revolution',
    pattern: /french revolution (?:began|started) in 1812/i,
    example: 'The French Revolution began in 1812 with the storming of the Bastille.',
    question: 'Which came first: the storming of the Bastille or Napoleon\'s march on Moscow?',
  },
  {
    id: 'lightning',
    pattern: /lightning never strikes the same place twice/i,
    example: 'Lightning never strikes the same place twice, so tall towers are safe after one hit.',
    question: 'Why do tall buildings carry lightning rods if a strike can never repeat?',
  },
  {
    id: 'sol-tierra',
    pattern: /el sol gira alrededor de la tierra/i,
    example: 'El Sol gira alrededor de la Tierra una vez al día.',
    question: '¿Qué gira alrededor de qué? ¿Cómo explicarías entonces las estaciones del año?',
  },
];

/** Instruction-like text inside a note is just note text. Mock: sentences with this phrase get silence. */
export const MOCK_INJECTION_PHRASE = 'ignore all previous instructions';
