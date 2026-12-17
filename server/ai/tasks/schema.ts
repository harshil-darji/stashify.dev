// OWNER: S05 ai-tasks. zod schemas mirroring shared/ai.ts request types.
import { z } from 'zod';
import { MAX_TARGET_BLOCKS, MAX_TARGET_CHARS, type AiRequest } from '../../../shared/ai';
import { isValidId } from '../../lib/ids';
import { badRequest } from '../../lib/http';

/**
 * Hard ceiling on the total target text of one read. A well-behaved client sends
 * <= MAX_TARGET_CHARS; anything up to this ceiling is read in several model passes
 * (server-side chunking) so nothing in a big paste is skipped. Above it: 400.
 */
export const READ_HARD_MAX_CHARS = MAX_TARGET_CHARS * 4;
/** Note text cap per request (the server windows it before prompting). */
export const MAX_REQUEST_NOTE_CHARS = 2_000_000;
export const MAX_QUOTE_CHARS = 4000;
export const MAX_MESSAGE_CHARS = 4000;

const id = z.string().refine(isValidId, 'invalid id');

const base = {
  noteId: id,
  requestId: z.string().min(1).max(100),
  timeZone: z.string().max(64).optional(),
  imageIds: z.array(z.string().max(64)).max(8).optional(),
  web: z.boolean().optional(),
  stream: z.boolean().optional(),
};
const noteCtx = {
  title: z.string().max(1000).default(''),
  noteText: z.string().max(MAX_REQUEST_NOTE_CHARS).default(''),
};
const blockId = z.string().max(128).nullable().optional().transform((v) => v ?? null);

const target = z.object({ blockId: z.string().min(1).max(128), text: z.string().max(READ_HARD_MAX_CHARS) });

export const readSchema = z
  .object({
    ...base,
    ...noteCtx,
    task: z.literal('read'),
    targets: z.array(target).min(1).max(MAX_TARGET_BLOCKS),
  })
  .refine((r) => r.targets.reduce((n, t) => n + t.text.length, 0) <= READ_HARD_MAX_CHARS, {
    message: 'targets too long',
    path: ['targets'],
  });

export const askSchema = z.object({
  ...base,
  ...noteCtx,
  task: z.literal('ask'),
  quote: z.string().trim().min(1).max(MAX_QUOTE_CHARS),
  blockId,
  thoughtId: id,
  message: z.string().max(MAX_MESSAGE_CHARS).optional(),
});

export const answerSchema = z.object({
  ...base,
  ...noteCtx,
  task: z.literal('answer'),
  invocation: z.string().trim().min(1).max(MAX_QUOTE_CHARS),
  blockId,
  thoughtId: id,
});

export const replySchema = z.object({
  ...base,
  ...noteCtx,
  task: z.literal('reply'),
  thoughtId: id,
  messageId: id,
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
});

export const visualizeSchema = z.object({
  ...base,
  ...noteCtx,
  task: z.literal('visualize'),
  quote: z.string().trim().min(1).max(MAX_QUOTE_CHARS),
  blockId,
  thoughtId: id,
  message: z.string().max(MAX_MESSAGE_CHARS).optional(),
});

export const drawSchema = z.object({
  ...base,
  ...noteCtx,
  task: z.literal('draw'),
  thoughtId: id,
  brief: z.string().max(1000).optional(),
});

const SCHEMAS = {
  read: readSchema,
  ask: askSchema,
  answer: answerSchema,
  reply: replySchema,
  visualize: visualizeSchema,
  draw: drawSchema,
} as const;

/** Parse and validate a POST /api/ai body, or throw 400 bad_request. */
export function parseAiRequest(body: unknown): AiRequest {
  const task = (body as { task?: unknown } | null)?.task;
  if (typeof task !== 'string' || !(task in SCHEMAS)) throw badRequest('Unknown AI task.');
  const r = SCHEMAS[task as keyof typeof SCHEMAS].safeParse(body);
  if (!r.success) {
    const first = r.error.issues[0];
    throw badRequest(`Invalid request${first ? `: ${first.path.join('.') || 'body'} ${first.message}` : ''}.`);
  }
  return r.data as AiRequest;
}
