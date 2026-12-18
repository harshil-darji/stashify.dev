// OWNER: S04 ai-provider. Frozen contract used by S05 (tasks), S11 (chat), S18 (tts).
import type { CliEngine } from '../../../shared/aiEngine';
import type { RawResult } from '../../search/normalize';
import type { AiErrorCode } from '../../../shared/aiError';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }; // data: URL

export interface ToolSpec {
  /** ^[a-zA-Z0-9_-]{1,64}$ */
  name: string;
  description: string;
  /** JSON Schema object for the arguments. */
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON text exactly as the model produced it. */
  arguments: string;
}

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';      // 'tool' added
  content: string | ContentPart[];
  /** assistant only: the calls this message made. */
  toolCalls?: ToolCall[];
  /** tool only: which call this answers. */
  toolCallId?: string;
}

export interface CompletionRequest {
  messages: ChatMsg[];
  /** Ask for a JSON object (response_format json_object where supported; always parse defensively). */
  json: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  tools?: ToolSpec[];
  toolChoice?: 'auto' | 'none';
}

export interface TokenUsage { inputTokens: number; outputTokens: number }

export interface CompletionResult {
  text: string;
  usage: TokenUsage;
  model: string;
  toolCalls?: ToolCall[];
  finishReason?: 'stop' | 'length' | 'tool_calls' | 'other';
  /** The endpoint rejected `tools`; the provider retried without them. */
  toolsUnsupported?: boolean;
}

export type StreamChunk = { type: 'delta'; text: string } | { type: 'done'; result: CompletionResult };

export interface AiProvider {
  /** 'cli:<tool>' (e.g. 'cli:claude'): the owner's own command-line tool (cli/). */
  readonly name: 'openai' | 'mock' | CliEngine;
  readonly model: string;
  readonly vision: boolean;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  /** Yields text deltas, then exactly one 'done'. */
  stream(req: CompletionRequest): AsyncIterable<StreamChunk>;
  /** Optional server TTS (OpenAI-compatible /audio/speech). */
  speak?(text: string, voice: string, speed: number, signal?: AbortSignal): Promise<{ audio: Buffer; mime: string }>;
  /** Supports native tool calling. */
  readonly tools?: boolean;
  /** The engine has its own web search that searchWeb() can run (a CLI tool such as Claude Code). */
  readonly canSearchWeb?: boolean;
  /** One web search with the engine's own search; raw results, or a ProviderError. */
  searchWeb?(query: string, o: { limit: number; signal?: AbortSignal; timeoutMs?: number }): Promise<RawResult[]>;
  /** The engine's plain-text name for error details ("Claude Code"); derived from `name` when absent. */
  readonly label?: string;
}

/** Extra facts about a failure, for the "Details" popover (server/ai/errorDetail.ts). */
export interface ProviderErrorInfo {
  /** The kind, when the provider knows it for sure (else it is guessed from status and message). */
  code?: AiErrorCode;
  /** More of the raw error (tool output, low-level cause). Shown only to the owner, redacted. */
  raw?: string;
}

/** Thrown for upstream failures; routes map it to 502 model_error. */
export class ProviderError extends Error {
  constructor(message: string, public status?: number, public info?: ProviderErrorInfo) { super(message); }
}
