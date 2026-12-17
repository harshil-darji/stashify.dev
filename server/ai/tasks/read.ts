// OWNER: S05 ai-tasks. task=read: the read-along margin notes (PLAN.md §4.2, §4.3).
import { MAX_TARGET_CHARS, MAX_NOTES_PER_READ, type ReadRequest, type TargetBlock } from '../../../shared/ai';
import { normalizeQuote, splitSentences } from '../../../shared/anchor';
import type { Source, Thought } from '../../../shared/types';
import { addThoughtMessage, getThought, insertThought, listThoughts } from '../../thoughts/repo';
import { tx } from '../../db/index';
import { normalizeReadOutput, validateReadNotes, type ValidNote } from '../validate';
import {
  buildMessages, callJson, guardProvider, maybeImages, maybeSearch, noteContext, record, usageNow, webWanted,
  type TaskEnv, type TaskResponse,
} from './common';

/** One model pass reads at most this much target text. */
export const READ_CHUNK_CHARS = MAX_TARGET_CHARS;

/**
 * Group targets into passes of <= maxChars, in document order. A block longer than maxChars
 * is split at sentence boundaries into several targets that keep its blockId.
 */
export function chunkTargets(targets: TargetBlock[], maxChars = READ_CHUNK_CHARS): TargetBlock[][] {
  const pieces: TargetBlock[] = [];
  for (const t of targets) {
    if (t.text.length <= maxChars) { pieces.push(t); continue; }
    let cur = '';
    for (const s of splitSentences(t.text)) {
      const sText = t.text.slice(s.start, s.end);
      if (sText.length > maxChars) {
        if (cur) { pieces.push({ blockId: t.blockId, text: cur }); cur = ''; }
        for (let i = 0; i < sText.length; i += maxChars) pieces.push({ blockId: t.blockId, text: sText.slice(i, i + maxChars) });
        continue;
      }
      if (cur && cur.length + 1 + sText.length > maxChars) { pieces.push({ blockId: t.blockId, text: cur }); cur = ''; }
      cur = cur ? `${cur} ${sText}` : sText;
    }
    if (cur) pieces.push({ blockId: t.blockId, text: cur });
  }
  const groups: TargetBlock[][] = [];
  let g: TargetBlock[] = [];
  let n = 0;
  for (const p of pieces) {
    if (g.length && n + p.text.length > maxChars) { groups.push(g); g = []; n = 0; }
    g.push(p);
    n += p.text.length;
  }
  if (g.length) groups.push(g);
  return groups;
}

/** Threads on this note whose quote sits in one of the target blocks (any status: never repeat). */
function priorThreads(env: TaskEnv, targets: TargetBlock[]): Thought[] {
  const all = listThoughts(env.ctx, env.user.id, env.note.id);
  const blockIds = new Set(targets.map((t) => t.blockId));
  const texts = targets.map((t) => normalizeQuote(t.text));
  return all.filter((t) => (t.blockId && blockIds.has(t.blockId)) || texts.some((x) => x.includes(normalizeQuote(t.quote))));
}

export async function runRead(env: TaskEnv, req: ReadRequest): Promise<TaskResponse> {
  // "Only when asked" notes never get unprompted notes, whatever the client sends.
  if (env.note.read_mode === 'ask') {
    return { requestId: req.requestId, said: false, thoughts: [], dropped: 0, usage: usageNow(env) };
  }
  const targets = req.targets.filter((t) => t.text.trim().length > 0);
  if (targets.length === 0) return { requestId: req.requestId, said: false, thoughts: [], dropped: 0, usage: usageNow(env) };

  const web = webWanted(env, req);
  const prior = priorThreads(env, targets);
  const existingQuotes = prior.map((t) => t.quote);
  const images = await maybeImages(env, req);
  const valid: ValidNote[] = [];
  const sourcesByPass: Source[][] = [];
  let dropped = 0;
  let usage = { inputTokens: 0, outputTokens: 0 };

  // Passes run in document order so nothing in a long paste is skipped.
  for (const group of chunkTargets(targets)) {
    const targetText = group.map((t) => t.text).join('\n\n');
    const sources = await maybeSearch(env, req, targetText);
    const ctxText = noteContext(req.noteText || env.note.body_text || targetText, targetText);
    const messages = buildMessages(
      env, 'read', sources.length > 0,
      {
        title: req.title || env.note.title,
        note: ctxText.note,
        excerpts: ctxText.excerpts,
        target: group,
        existing: prior.filter((t) => t.status === 'open').map((t) => t.quote),
        web: sources,
      },
      images,
    );
    const call = await guardProvider(env, 'read', web, () => callJson(env, messages, normalizeReadOutput));
    usage = { inputTokens: usage.inputTokens + call.usage.inputTokens, outputTokens: usage.outputTokens + call.usage.outputTokens };
    if (call.value === null) continue; // unparseable twice: silence for this pass
    if (!call.value.say) continue;
    const v = validateReadNotes(call.value.notes, group, [...existingQuotes, ...valid.map((n) => n.quote)], MAX_NOTES_PER_READ);
    dropped += v.dropped;
    for (const n of v.notes) { valid.push(n); sourcesByPass.push(sources); }
  }

  const persona = env.persona;
  const ids = tx(env.ctx.db, () =>
    valid.map((n, i) => {
      const id = insertThought(env.ctx, env.user.id, {
        noteId: env.note.id, kind: n.kind, origin: 'read', quote: n.quote, blockId: n.blockId, occurrence: n.occurrence,
        personaId: persona?.personaId ?? null, personaVersionId: persona?.id ?? null,
      });
      addThoughtMessage(env.ctx, env.user.id, { thoughtId: id, author: 'ai', text: n.text, sources: sourcesByPass[i] });
      return id;
    }),
  );
  const said = ids.length > 0;
  record(env, 'read', said, web, usage);
  return {
    requestId: req.requestId,
    said,
    thoughts: ids.map((id) => getThought(env.ctx, env.user.id, id)).filter((t): t is Thought => t !== null),
    dropped,
    usage: usageNow(env),
  };
}
