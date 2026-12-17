// OWNER: S15 library-quickfind. Polite live region for library toasts (delete · Undo).
import { useStore } from '../lib/store';
import { dismissToast, runToastAction, toastStore } from './toast';
import './sidebar.css';

export function Toasts() {
  const toasts = useStore(toastStore, (s) => s.toasts);
  return (
    <div className="lib-toasts" role="status" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <div key={t.id} className="lib-toast" data-testid="lib-toast">
          <span className="lib-toast-msg">{t.message}</span>
          {t.actionLabel && (
            <button type="button" className="lib-toast-action" data-testid="lib-toast-undo" onClick={() => void runToastAction(t.id)}>
              {t.actionLabel}
            </button>
          )}
          <button type="button" className="lib-toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
