// OWNER: S09 threads-ui. A small self-mounting toast host for thread actions
// ("Dismissed · Undo"). It mounts its own root on first use, so no page needs to render it.
// Other slices may reuse showToast() (e.g. S08 for the auto-resolve undo).
import { useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createStore, useStore } from '../lib/store';
import './threads.css';

export interface ToastInput {
  message: string;
  /** Label of the one action button, e.g. "Undo". */
  actionLabel?: string;
  onAction?: () => void;
  /** Auto-hide after this many ms (default 5000). */
  ms?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

const toastStore = createStore<{ items: ToastItem[] }>({ items: [] });
let seq = 0;
let root: Root | null = null;
let host: HTMLElement | null = null;

function ensureHost(): void {
  if (typeof document === 'undefined') return;
  if (host && document.body.contains(host)) return;
  host = document.createElement('div');
  host.className = 'thread-toast-host';
  document.body.appendChild(host);
  root = createRoot(host);
  root.render(<ToastList />);
}

export function showToast(t: ToastInput): number {
  ensureHost();
  const id = ++seq;
  // One toast at a time keeps it calm: a newer one replaces the older.
  toastStore.set({ items: [{ ...t, id }] });
  return id;
}

export function hideToast(id: number): void {
  toastStore.set((s) => ({ items: s.items.filter((x) => x.id !== id) }));
}

/** Test helper: drop every toast and unmount the host. */
export function resetToasts(): void {
  toastStore.set({ items: [] });
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
}

function ToastList() {
  const items = useStore(toastStore, (s) => s.items);
  return (
    <div className="thread-toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <ToastView key={t.id} t={t} />
      ))}
    </div>
  );
}

function ToastView({ t }: { t: ToastItem }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => hideToast(t.id), t.ms ?? 5000);
  };
  const pause = () => {
    if (timer.current) clearTimeout(timer.current);
  };
  useEffect(() => {
    start();
    return pause;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.id]);
  return (
    <div className="thread-toast" data-testid="thread-toast" onMouseEnter={pause} onMouseLeave={start} onFocus={pause} onBlur={start}>
      <span>{t.message}</span>
      {t.actionLabel && t.onAction && (
        <button
          type="button"
          className="thread-toast-action"
          data-testid="thread-toast-action"
          onClick={() => {
            hideToast(t.id);
            t.onAction?.();
          }}
        >
          {t.actionLabel}
        </button>
      )}
    </div>
  );
}
