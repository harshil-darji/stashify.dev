// OWNER: S09 threads-ui. Which thread messages are still streaming in.
// S08 (replyInThread / askAboutSelection) may call markStreaming(messageId, true) when a stream
// starts and markStreaming(messageId, false) when it ends. Without it, the card still treats an
// empty AI message as "thinking" and shows the ink line.
import { createStore, useStore } from '../lib/store';

const streamingStore = createStore<{ ids: ReadonlySet<string> }>({ ids: new Set() });

export function markStreaming(messageId: string, on: boolean): void {
  streamingStore.set((s) => {
    if (s.ids.has(messageId) === on) return s;
    const ids = new Set(s.ids);
    if (on) ids.add(messageId);
    else ids.delete(messageId);
    return { ids };
  });
}

export function isStreaming(messageId: string): boolean {
  return streamingStore.get().ids.has(messageId);
}

export function useStreamingIds(): ReadonlySet<string> {
  return useStore(streamingStore, (s) => s.ids);
}
