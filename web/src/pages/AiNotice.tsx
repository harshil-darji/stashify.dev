// OWNER: S19 app-shell. One calm line when the AI can't help right now (switched off, not
// configured, over its limit, unreachable). It never covers the page or blocks typing.
import { useState } from 'react';
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { sessionStore } from '../state/session';
import { AI_CALL_NAME } from '../../../shared/brand';
import type { AiStatus } from '../../../shared/types';
import { ErrorDetails } from '../ai/ErrorDetails';

/** The notice text for the current state, or null when all is well. Exported for tests. */
export function aiNoticeText(ai: AiStatus | null, sessionNotice: string | null): string | null {
  if (sessionNotice) return sessionNotice;
  if (!ai) return null;
  if (!ai.enabled) return ai.message || `${AI_CALL_NAME} is resting for now, so the margin stays quiet.`;
  if (ai.usage && ai.usage.remaining !== null && ai.usage.remaining <= 0) {
    return ai.message || `You've used this period's margin notes. ${AI_CALL_NAME} will be back when it resets.`;
  }
  return null;
}

export function AiNotice() {
  const ai = useStore(sessionStore, (s) => s.ai);
  const sessionNotice = useStore(noteSession, (s) => s.aiNotice);
  const sessionDetail = useStore(noteSession, (s) => s.aiNoticeDetail);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const text = aiNoticeText(ai, sessionNotice);
  if (!text || text === dismissed) return null;
  // Details only for the model failure the session notice is about.
  const detail = sessionNotice && text === sessionNotice ? sessionDetail : null;

  const close = () => {
    setDismissed(text);
    if (sessionNotice) noteSession.patch({ aiNotice: null, aiNoticeDetail: null });
  };

  return (
    <div className="np-notice" data-testid="ai-notice" role="status" aria-live="polite">
      <span className="np-notice-dot" aria-hidden="true" />
      <p className="np-notice-text">
        {text} <span className="np-notice-safe">Your writing still saves as usual.</span>
        {detail && <ErrorDetails detail={detail} testId="ai-notice-details" placement="bottom" />}
      </p>
      <button type="button" className="np-notice-close" aria-label="Hide this notice" onClick={close}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
