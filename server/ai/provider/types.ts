// OWNER: S04 ai-provider. Frozen contract used by S05 (tasks), S11 (chat), S18 (tts).
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }; // data: URL

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface CompletionRequest {
  messages: ChatMsg[];
  /** Ask for a JSON object (response_format json_object where supported; always parse defensively). */
  json: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface TokenUsage { inputTokens: number; outputTokens: number }

export interface CompletionResult {
  text: string;
  usage: TokenUsage;
  model: string;
}

export type StreamChunk = { type: 'delta'; text: string } | { type: 'done'; result: CompletionResult };

export interface AiProvider {
  readonly name: 'openai' | 'mock';
  readonly model: string;
  readonly vision: boolean;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  /** Yields text deltas, then exactly one 'done'. */
  stream(req: CompletionRequest): AsyncIterable<StreamChunk>;
  /** Optional server TTS (OpenAI-compatible /audio/speech). */
  speak?(text: string, voice: string, speed: number, signal?: AbortSignal): Promise<{ audio: Buffer; mime: string }>;
}

/** Thrown for upstream failures; routes map it to 502 model_error. */
export class ProviderError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}
