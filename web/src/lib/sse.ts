// OWNER: S19 app-shell (planner contract, frozen). POST + Server-Sent Events reader.
// EventSource can't POST, so we parse the stream from fetch().
import type { AiStreamEvent } from '../../../shared/ai';
import { ApiError } from './api';

export async function* postSse(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<AiStreamEvent> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  const ctype = res.headers.get('content-type') ?? '';
  if (!res.ok || !ctype.includes('text/event-stream')) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(res.status, data.error ?? 'error', data.message ?? res.statusText, data);
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) yield JSON.parse(data) as AiStreamEvent;
    }
  }
}
