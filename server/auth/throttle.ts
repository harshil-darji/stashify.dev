// OWNER: Slice A (auth server). In-memory failure throttle (single process, resets on restart).
// Counts failures per key inside a window; at `max` failures the key locks for `lockMs`.
// A success clears the key. Used for password sign-in, password changes and pairing codes.
//
//   const t = new Throttle({ max: 5, windowMs: 15 * 60_000, lockMs: 5 * 60_000 });
//   if (t.check(key).locked) → 429
//   on a miss: t.fail(key)   on a hit: t.succeed(key)
export interface ThrottleOptions {
  /** Failures inside the window that lock the key. */
  max: number;
  windowMs: number;
  lockMs: number;
  /** Clock (tests). Default Date.now. */
  now?: () => number;
}

export interface ThrottleState {
  locked: boolean;
  retryAfterMs: number;
}

interface Entry {
  failures: number;
  windowEnd: number;
  lockedUntil: number;
}

const SWEEP_MS = 10 * 60_000;

export class Throttle {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private lastSweep: number;

  constructor(private readonly o: ThrottleOptions) {
    if (!(o.max > 0) || !(o.windowMs > 0) || !(o.lockMs > 0)) throw new Error('Throttle: max, windowMs and lockMs must be > 0');
    this.now = o.now ?? Date.now;
    this.lastSweep = this.now();
  }

  private sweep(t: number): void {
    if (t - this.lastSweep < SWEEP_MS) return;
    this.lastSweep = t;
    for (const [k, e] of this.entries) if (e.lockedUntil <= t && e.windowEnd <= t) this.entries.delete(k);
  }

  check(key: string): ThrottleState {
    const t = this.now();
    this.sweep(t);
    const e = this.entries.get(key);
    if (e && e.lockedUntil > t) return { locked: true, retryAfterMs: e.lockedUntil - t };
    return { locked: false, retryAfterMs: 0 };
  }

  /** Record a failure. Returns the state after it (locked once the limit is reached). */
  fail(key: string): ThrottleState {
    const t = this.now();
    this.sweep(t);
    let e = this.entries.get(key);
    if (!e || (e.windowEnd <= t && e.lockedUntil <= t)) {
      e = { failures: 0, windowEnd: t + this.o.windowMs, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures += 1;
    if (e.failures >= this.o.max && e.lockedUntil <= t) {
      e.lockedUntil = t + this.o.lockMs;
      // After the lock ends, counting starts over.
      e.failures = 0;
      e.windowEnd = e.lockedUntil;
    }
    return e.lockedUntil > t ? { locked: true, retryAfterMs: e.lockedUntil - t } : { locked: false, retryAfterMs: 0 };
  }

  succeed(key: string): void {
    this.entries.delete(key);
  }

  /** Forget everything (tests). */
  reset(): void {
    this.entries.clear();
  }
}
