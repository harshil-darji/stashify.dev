// OWNER: S01 server-core. Housekeeping: drop rows that can never be used again.
import type { DB } from './index';

const DAY = 24 * 60 * 60 * 1000;

export interface PruneResult {
  sessions: number;
  magicLinks: number;
  oauthStates: number;
}

/**
 * Delete expired sessions, magic links and OAuth states. Magic links and OAuth states are
 * kept for a day past expiry so a late click still gets the "link expired" answer rather
 * than looking unknown (both end in the same sign-in error page either way).
 */
export function pruneExpired(db: DB, now: number = Date.now()): PruneResult {
  const n = (sql: string, ...args: number[]) => Number(db.prepare(sql).run(...args).changes);
  return {
    sessions: n('DELETE FROM sessions WHERE expires_at < ?', now),
    magicLinks: n('DELETE FROM magic_links WHERE expires_at < ?', now - DAY),
    oauthStates: n('DELETE FROM oauth_states WHERE expires_at < ?', now - DAY),
  };
}

/** Run pruneExpired now and then every `everyMs`. Returns a stop function. The timer never keeps the process alive. */
export function startMaintenance(db: DB, opts: { everyMs?: number; now?: () => number } = {}): () => void {
  const now = opts.now ?? Date.now;
  const run = () => {
    try {
      pruneExpired(db, now());
    } catch (e) {
      console.error('[db] maintenance failed:', (e as Error).message);
    }
  };
  run();
  const timer = setInterval(run, opts.everyMs ?? 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
