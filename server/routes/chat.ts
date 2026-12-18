// OWNER: S11 side-chat. Note-scoped side chat.
//   GET    /api/notes/:id/chat                      -> ChatHistory
//   DELETE /api/notes/:id/chat                      -> {ok}
//   POST   /api/notes/:id/chat                      -> SSE AiStreamEvent (start, tool*, sources?, delta*, memory?, done)
//   POST   /api/notes/:id/chat/:messageId/pin       -> ThoughtResponse (S11 addition: pin an answer into the margin)
//   POST   /api/notes/:id/chat/tool-calls/:callId   -> SSE on the same AI message (start, tool, sources, delta, approval, done)
// Errors before the stream opens are JSON (AiErrorBody): 400, 404, 429 limit, 503 ai_unavailable.
// Deciding an app call also answers 409 args_changed / already_decided and 410 approval_expired.
import { Router } from 'express';
import { z } from 'zod';
import { HttpError, badRequest, currentUser, h, notFound, type Ctx } from '../lib/http';
import { isValidId, newId } from '../lib/ids';
import { openSse } from '../lib/sse';
import { getOwnedNote } from '../notes/access';
import { assertUnderLimit } from '../ai/usage';
import { getProvider } from '../ai/provider/index';
import { getThought, insertThought, addThoughtMessage, updateThought } from '../thoughts/repo';
import type { ChatHistory, ThoughtResponse } from '../../shared/api';
import type { ChatRequest } from '../../shared/ai';
import { chatIdTaken, clearChat, getChatMessage, insertChatMessage, listChat } from '../ai/chat/repo';
import { resumeChatTurn, runChatTurn } from '../ai/chat/run';
import { chatErrorBody, viewerIsOwner } from '../ai/errorDetail';
import { decideToolCall, expirePendingForNote } from '../ai/chat/approvals';

export const CHAT_TEXT_MAX = 8000;
export const CHAT_NOTE_MAX = 3_000_000;
export const PIN_QUOTE_MAX = 1000;

/** S11 addition (not in shared/api.ts yet): body of POST /api/notes/:id/chat/:messageId/pin. */
export interface ChatPinRequest {
  /** Text in the note to anchor the pinned answer to (a sentence or a selection). */
  quote: string;
  blockId?: string | null;
  occurrence?: number;
}

const id = z.string().refine(isValidId, 'Invalid id.');

const chatSchema = z.object({
  id,
  text: z.string().trim().min(1, 'Say something first.').max(CHAT_TEXT_MAX),
  near: z.string().max(20_000).optional(),
  noteText: z.string().max(CHAT_NOTE_MAX),
  title: z.string().max(500),
  web: z.boolean().optional(),
  workspace: z.boolean().optional(),
  imageIds: z.array(id).max(8).optional(),
  timeZone: z.string().max(64).optional(),
});

const decisionSchema = z.object({
  decision: z.enum(['approve', 'deny']),
  argsHash: z.string().regex(/^[0-9a-f]{64}$/, 'Invalid argsHash.'),
});

const pinSchema = z.object({
  quote: z.string().trim().min(1).max(PIN_QUOTE_MAX),
  blockId: z.string().max(128).nullable().optional(),
  occurrence: z.number().int().min(0).max(10_000).optional(),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw badRequest(r.error.issues[0]?.message ?? 'Invalid request.');
  return r.data;
}

export function chatRouter(ctx: Ctx): Router {
  const r = Router();

  r.get('/api/notes/:id/chat', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const out: ChatHistory = { messages: listChat(ctx, user.id, note.id) };
    res.json(out);
  }));

  r.delete('/api/notes/:id/chat', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    expirePendingForNote(ctx, user.id, note.id);
    clearChat(ctx, user.id, note.id);
    res.json({ ok: true });
  }));

  r.post('/api/notes/:id/chat', h(async (req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const body = parse(chatSchema, req.body) as ChatRequest;
    if (chatIdTaken(ctx, body.id)) throw new HttpError(409, 'conflict', 'That message was already sent.');
    assertUnderLimit(ctx, user.id);
    const provider = getProvider(ctx, user.id);
    if (!provider) throw new HttpError(503, 'ai_unavailable', 'The AI is not available right now. Your writing still saves as usual.');

    // A new message supersedes any app call still waiting for a decision on this note.
    expirePendingForNote(ctx, user.id, note.id);
    const userMessage = insertChatMessage(ctx, user.id, { id: body.id, noteId: note.id, author: 'user', text: body.text });
    const aiMessageId = newId();
    const sse = openSse(res);
    sse.send({ type: 'start', requestId: body.id, messageId: aiMessageId });
    try {
      await runChatTurn(ctx, sse, { user, note, req: body, provider, userMessage, aiMessageId });
    } catch (e) {
      console.error('[chat]', e instanceof Error ? e.message : e);
      sse.send({ type: 'error', error: chatErrorBody(e, { provider, owner: viewerIsOwner(ctx, user.id) }) });
    } finally {
      sse.close();
    }
  }));

  // Allow or decline one app call. Checked before the stream opens; what runs is the stored copy
  // of the arguments, bound to the hash the writer was shown.
  r.post('/api/notes/:id/chat/tool-calls/:callId', h(async (req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const callId = String(req.params.callId);
    if (!isValidId(callId)) throw notFound('That app request was not found.');
    const body = parse(decisionSchema, req.body);
    const provider = getProvider(ctx, user.id);
    if (!provider) throw new HttpError(503, 'ai_unavailable', 'The AI is not available right now. Your writing still saves as usual.');
    const call = decideToolCall(ctx, user.id, note.id, callId, body);

    const sse = openSse(res);
    sse.send({ type: 'start', requestId: call.id, messageId: call.message_id });
    try {
      await resumeChatTurn(ctx, sse, { user, noteId: note.id, provider, call });
    } catch (e) {
      console.error('[chat]', e instanceof Error ? e.message : e);
      sse.send({ type: 'error', error: chatErrorBody(e, { provider, owner: viewerIsOwner(ctx, user.id) }) });
    } finally {
      sse.close();
    }
  }));

  r.post('/api/notes/:id/chat/:messageId/pin', h((req, res) => {
    const user = currentUser(res);
    const note = getOwnedNote(ctx, user.id, String(req.params.id));
    const msg = getChatMessage(ctx, user.id, note.id, String(req.params.messageId));
    if (!msg) throw notFound('Message not found.');
    if (msg.author !== 'ai') throw badRequest('Only answers can be pinned.');
    const body = parse(pinSchema, req.body);
    const thoughtId = insertThought(ctx, user.id, {
      noteId: note.id, kind: 'remark', origin: 'ask', quote: body.quote, blockId: body.blockId ?? null,
      occurrence: body.occurrence ?? 0, personaId: note.persona_id,
    });
    addThoughtMessage(ctx, user.id, { thoughtId, author: 'ai', text: msg.text, svg: msg.svg, sources: msg.sources });
    updateThought(ctx, user.id, thoughtId, { pinned: true });
    const thought = getThought(ctx, user.id, thoughtId);
    if (!thought) throw notFound();
    const out: ThoughtResponse = { thought };
    res.status(201).json(out);
  }));

  return r;
}
