// A small FIFO limit on how many command-line AI runs happen at once. Waiters honour abort.
import { ProviderError } from '../types';

export class RunLimiter {
  private active = 0;
  private readonly queue: { resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal; onAbort?: () => void }[] = [];

  constructor(public max: number) {}

  get running(): number { return this.active; }
  get waiting(): number { return this.queue.length; }

  /** Wait for a slot; returns a release function to call exactly once. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw cancelled();
    if (this.active < this.max) {
      this.active++;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const entry: (typeof this.queue)[number] = { resolve, reject, signal };
      if (signal) {
        entry.onAbort = () => {
          const i = this.queue.indexOf(entry);
          if (i !== -1) this.queue.splice(i, 1);
          reject(cancelled());
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
    });
    return this.releaser();
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.queue.shift();
      if (next) {
        if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
        next.resolve(); // the slot passes straight to the next waiter
      } else {
        this.active--;
      }
    };
  }
}

function cancelled(): ProviderError {
  return new ProviderError('The AI request was cancelled.', 499, { code: 'aborted' });
}

/** Two runs at a time across the whole server; the rest wait their turn. */
export const cliLimiter = new RunLimiter(2);
