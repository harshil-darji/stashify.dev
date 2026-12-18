// OWNER: Slice E (web connect apps). A synchronous in-memory BroadcastChannel for tests.
export class FakeBroadcastChannel {
  static open = new Set<FakeBroadcastChannel>();
  static posted: { name: string; data: unknown }[] = [];
  static reset(): void {
    FakeBroadcastChannel.open.clear();
    FakeBroadcastChannel.posted = [];
  }

  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(public name: string) {
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    FakeBroadcastChannel.posted.push({ name: this.name, data });
    for (const ch of FakeBroadcastChannel.open) {
      if (ch !== this && ch.name === this.name) ch.onmessage?.({ data } as MessageEvent);
    }
  }
  close(): void {
    FakeBroadcastChannel.open.delete(this);
  }
}
