// OWNER: S08 readalong-client. The quiet reading state: one breathing ochre dot while a request is
// in flight, "Reading 3 of 12 · Stop" for long queues, a calm offline line, and the
// "Settled · Undo" offer after a thread auto-resolves. Rendered by the margin footer / note page.
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { readAlongStore, stopReading } from './store';
import { undoAutoResolve } from '../ai/actions';
import './readalong.css';

export function ReadingIndicator() {
  const reading = useStore(noteSession, (s) => s.reading);
  const phase = useStore(readAlongStore, (s) => s.phase);
  const done = useStore(readAlongStore, (s) => s.done);
  const total = useStore(readAlongStore, (s) => s.total);
  const undo = useStore(readAlongStore, (s) => s.undo);
  const showProgress = total > 1 && (phase === 'reading' || phase === 'offline' || phase === 'retrying');
  const current = Math.min(total, done + 1);

  if (!reading && !showProgress && phase !== 'offline' && !undo) return null;

  return (
    <div className="ra-status" data-testid="reading-indicator" role="status" aria-live="polite">
      {reading && <span className="ra-dot" aria-hidden="true" />}
      {reading && !showProgress && <span className="ra-sr">Reading along</span>}
      {showProgress && (
        <span className="ra-progress" data-testid="reading-progress">
          Reading {current} of {total}
          <span aria-hidden="true"> · </span>
          <button type="button" className="ra-link" data-testid="reading-stop" onClick={stopReading}>
            Stop
          </button>
        </span>
      )}
      {phase === 'offline' && (
        <span className="ra-offline" data-testid="reading-offline">
          Offline for now. Reading picks up when you&apos;re back.
        </span>
      )}
      {undo && (
        <span className="ra-undo">
          Marked as settled
          <span aria-hidden="true"> · </span>
          <button type="button" className="ra-link" data-testid="reading-undo" onClick={() => void undoAutoResolve()}>
            Undo
          </button>
        </span>
      )}
    </div>
  );
}
