// OWNER: Slice E (web connect apps). Paste an access token for an app. The token is sent once
// and never shown again.
import { useId, useState, type FormEvent } from 'react';
import { safeUrl } from '../../../shared/url';

export function TokenForm(props: {
  appName: string;
  label: string;
  hint: string;
  helpUrl: string | null;
  onSubmit(token: string): Promise<void>;
  onCancel(): void;
}) {
  const [token, setToken] = useState('');
  const helpUrl = safeUrl(props.helpUrl);
  const [busy, setBusy] = useState(false);
  const id = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = token.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      await props.onSubmit(t);
      setToken('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="apps-form" onSubmit={submit} data-testid="app-token-form" aria-label={`Paste a token for ${props.appName}`}>
      <label className="apps-field" htmlFor={`${id}-token`}>
        <span>{props.label}</span>
        <input
          id={`${id}-token`}
          className="set-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={4096}
          value={token}
          aria-describedby={`${id}-hint`}
          data-testid="app-token-input"
          onChange={(e) => setToken(e.currentTarget.value)}
        />
      </label>
      <p className="apps-hint" id={`${id}-hint`}>
        {props.hint}
        {helpUrl && (
          <>
            {' '}
            <a href={helpUrl} target="_blank" rel="noreferrer noopener" data-testid="app-token-help">Where to find it</a>
          </>
        )}
      </p>
      <div className="apps-actions">
        <button type="submit" className="set-btn is-primary" disabled={busy || !token.trim()} data-testid="app-token-save">
          {busy ? 'Checking…' : 'Connect'}
        </button>
        <button type="button" className="set-btn" onClick={props.onCancel}>Cancel</button>
      </div>
    </form>
  );
}
