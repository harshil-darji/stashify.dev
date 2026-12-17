// OWNER: S19 app-shell. First-run "What should I call you?" card (Save / Skip).
// Not a modal: it sits above the welcome note and the page stays usable around it.
import { useId, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { sessionStore } from '../state/session';
import { AI_CALL_NAME } from '../../../shared/brand';
import './onboarding.css';

const MAX_NAME = 80;

export function NamePrompt({ onDone }: { onDone(): void }) {
  const s = sessionStore.get();
  const [name, setName] = useState(s.displayName ?? s.user?.displayName ?? '');
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const hintId = useId();

  // Saving never blocks: the store updates at once and the request finishes in the background.
  const finish = (displayName: string | null) => {
    setBusy(true);
    sessionStore.patch({ onboarded: true, ...(displayName !== null ? { displayName } : {}) });
    const patch = displayName !== null ? { displayName, onboarded: true } : { onboarded: true };
    void api.patchSettings(patch).catch(() => {
      /* try again next session; the prompt shows again only if the server never heard */
    });
    onDone();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim().slice(0, MAX_NAME);
    finish(trimmed ? trimmed : null);
  };

  return (
    <form className="ob-card" data-testid="name-prompt" onSubmit={onSubmit} aria-labelledby={`${inputId}-label`}>
      <p className="ob-title ai-voice" id={`${inputId}-label`}>
        What should I call you?
      </p>
      <p className="ob-hint" id={hintId}>
        {AI_CALL_NAME} uses it now and then in the margin. You can change it later in Settings.
      </p>
      <div className="ob-row">
        <label htmlFor={inputId} className="visually-hidden">
          Your name
        </label>
        <input
          id={inputId}
          className="ob-input"
          data-testid="name-prompt-input"
          value={name}
          maxLength={MAX_NAME}
          autoComplete="given-name"
          placeholder="Your name"
          aria-describedby={hintId}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="app-pill app-pill-primary" data-testid="name-prompt-save" disabled={busy}>
          Save
        </button>
        <button type="button" className="app-pill" data-testid="name-prompt-skip" disabled={busy} onClick={() => finish(null)}>
          Skip
        </button>
      </div>
    </form>
  );
}
