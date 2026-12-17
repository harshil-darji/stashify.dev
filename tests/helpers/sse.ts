// OWNER: S01 server-core. Read a whole SSE response in tests.
//   const res = await alice.fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
//   const events = await readSse<AiStreamEvent>(res);
import { parseSseEvents } from '../../server/lib/sse';

export { parseSseEvents };

export async function readSse<T = { type: string }>(res: Response): Promise<T[]> {
  return parseSseEvents<T>(await res.text());
}
