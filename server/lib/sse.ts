// OWNER: S01 server-core. Server-Sent Events helper used by /api/ai (stream) and chat.
import type { Response } from 'express';
import type { AiStreamEvent } from '../../shared/ai';

export interface SseWriter {
  send(ev: AiStreamEvent): void;
  close(): void;
  /** True once the client disconnected; abort model calls when set. */
  readonly closed: boolean;
  readonly signal: AbortSignal;
}

export function openSse(res: Response): SseWriter {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const ac = new AbortController();
  let closed = false;
  res.on('close', () => { closed = true; ac.abort(); });
  const ping = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15000);
  return {
    send(ev) {
      if (closed) return;
      res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    },
    close() {
      clearInterval(ping);
      if (!closed) { closed = true; res.end(); }
    },
    get closed() { return closed; },
    signal: ac.signal,
  };
}
