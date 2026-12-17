// OWNER: S15 library-quickfind. A tiny toast queue (one visible at a time) for library actions:
// "Note deleted · Undo". Rendered by <Toasts/> (mounted from QuickFind, which App always renders).
import { createStore } from '../lib/store';

export interface Toast {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  /** ms before it goes away by itself. */
  timeout: number;
}

export const toastStore = createStore<{ toasts: Toast[] }>({ toasts: [] });

let seq = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function showToast(t: Omit<Toast, 'id' | 'timeout'> & { timeout?: number }): number {
  const id = ++seq;
  const toast: Toast = { timeout: 5000, ...t, id };
  // Keep at most three; newest last.
  toastStore.set((s) => ({ toasts: [...s.toasts, toast].slice(-3) }));
  timers.set(id, setTimeout(() => dismissToast(id), toast.timeout));
  return id;
}

export function dismissToast(id: number): void {
  const tm = timers.get(id);
  if (tm) clearTimeout(tm);
  timers.delete(id);
  toastStore.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export async function runToastAction(id: number): Promise<void> {
  const t = toastStore.get().toasts.find((x) => x.id === id);
  dismissToast(id);
  await t?.onAction?.();
}
