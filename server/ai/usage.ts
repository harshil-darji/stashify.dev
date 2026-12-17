// OWNER: S04 ai-provider. Frozen exports: usageInfo, assertUnderLimit, recordUsage.
// A per-user monthly counter of counted responses. Silence is never counted.
// Hitting the limit only affects AI calls (429); notes always save.
import type { Ctx } from '../lib/http';
import { HttpError } from '../lib/http';
import { newId } from '../lib/ids';
import type { UsageInfo } from '../../shared/types';

function periodStart(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function usageInfo(ctx: Ctx, userId: string): UsageInfo {
  const start = periodStart(ctx.now());
  const row = ctx.db.prepare('SELECT COALESCE(SUM(counted), 0) AS used FROM usage_events WHERE user_id = ? AND created_at >= ?').get(userId, start) as { used: number };
  const limit = ctx.config.ai.monthlyLimit;
  const used = Number(row.used);
  return { used, limit, remaining: limit === null ? null : Math.max(0, limit - used), periodStart: start };
}

export function assertUnderLimit(ctx: Ctx, userId: string): UsageInfo {
  const u = usageInfo(ctx, userId);
  if (u.remaining !== null && u.remaining <= 0) {
    throw new HttpError(429, 'limit', 'You have used this month\'s AI responses. Your writing still saves as usual.', { usage: u });
  }
  return u;
}

export function recordUsage(
  ctx: Ctx,
  userId: string,
  e: { task: string; counted: boolean; web?: boolean; inputTokens?: number; outputTokens?: number },
): void {
  ctx.db.prepare(
    'INSERT INTO usage_events (id, user_id, task, counted, web, input_tokens, output_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(newId(), userId, e.task, e.counted ? 1 : 0, e.web ? 1 : 0, e.inputTokens ?? 0, e.outputTokens ?? 0, ctx.now());
}
