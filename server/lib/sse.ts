// OWNER: S01 server-core. Server-Sent Events helper used by /api/ai (stream) and chat.
//
//   const sse = openSse(res);
//   sse.send({ type: 'start', ... });
//   for await (const chunk of provider.stream({ signal: sse.signal })) sse.send({ type: 'delta', text: chunk });
//   sse.send({ type: 'done', ... });
//   sse.close();
//
// Every event is written as `event: <type>` + one `data:` line of JSON. A comment ping every
// 15s keeps proxies from closing an idle stream. When the client disconnects, `closed` turns
// true and `signal` aborts so model calls stop.
import type { Response } from 'express';
import type { AiStreamEvent } from '../../shared/ai';

export interface SseWriter {
  send(ev: AiStreamEvent): void;
  close(): void;
  /** True once the client disconnected; abort model calls when set. */
  readonly closed: boolean;
  readonly signal: AbortSignal;
}

export interface SseOptions {
  /** Keep-alive comment interval (ms). Default 15000. */
  pingMs?: number;
}

/** Serialise one event in SSE wire format. JSON never contains a raw newline, so one data line suffices. */
export function formatSseEvent(ev: { type: string }): string {
  return `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
}

export function openSse(res: Response, opts: SseOptions = {}): SseWriter {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // nginx: don't buffer
  res.flushHeaders?.();
  res.socket?.setNoDelay?.(true);
  const ac = new AbortController();
  let closed = false;
  let ping: ReturnType<typeof setInterval> | null = null;

  const finish = () => {
    if (ping) { clearInterval(ping); ping = null; }
    if (!closed) { closed = true; ac.abort(); }
  };
  // 'close' fires both when we end the response and when the client goes away.
  res.on('close', finish);
  res.on('error', finish);

  const write = (chunk: string) => {
    if (closed || res.writableEnded || res.destroyed) return;
    try {
      res.write(chunk);
    } catch {
      finish();
    }
  };

  ping = setInterval(() => write(': ping\n\n'), opts.pingMs ?? 15000);
  ping.unref?.();

  return {
    send(ev) {
      write(formatSseEvent(ev));
    },
    close() {
      if (closed) return;
      if (ping) { clearInterval(ping); ping = null; }
      closed = true;
      if (!res.writableEnded) res.end();
    },
    get closed() { return closed; },
    signal: ac.signal,
  };
}

/** Parse an SSE body (as read by a test or a fetch reader) into its JSON events. */
export function parseSseEvents<T = unknown>(body: string): T[] {
  const out: T[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try { out.push(JSON.parse(data) as T); } catch { /* skip malformed */ }
  }
  return out;
}
