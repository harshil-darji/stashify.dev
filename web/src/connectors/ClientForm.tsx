// OWNER: Slice E (web connect apps). Owner only: save the OAuth client ID/secret for an app that
// doesn't let us register one by ourselves. The secret field is never prefilled.
import { useId, useState, type FormEvent } from 'react';
import { connectorsApi, connectorErrorText } from '../lib/connectorsApi';
import { copyText } from '../threads/actions';

export function ClientForm(props: {
  connectorId: string;
  appName: string;
  redirectUri: string;
  /** A client is already saved: offer to remove it. */
  configured: boolean;
  onSaved(): void;
  onCancel?(): void;
}) {
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const id = useId();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const cid = clientId.trim();
    if (!cid || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await connectorsApi.saveClient(props.connectorId, { clientId: cid, clientSecret: secret.trim() || null });
      setSecret('');
      setMsg({ text: `Saved. People can now sign in to ${props.appName}.`, error: false });
      props.onSaved();
    } catch (err) {
      setMsg({ text: connectorErrorText(err, 'That did not save. Try again.'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await connectorsApi.removeClient(props.connectorId);
      setMsg({ text: 'Removed.', error: false });
      props.onSaved();
    } catch (err) {
      setMsg({ text: connectorErrorText(err, 'That did not remove. Try again.'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const ok = await copyText(props.redirectUri);
    setMsg({ text: ok ? 'Copied the redirect address.' : "Couldn't reach the clipboard.", error: !ok });
  };

  return (
    <form className="apps-form" onSubmit={save} data-testid="app-client-form" aria-label={`Client for ${props.appName}`}>
      <p className="apps-hint">
        {props.appName} needs a client you create in its developer settings. Use this redirect address there:
      </p>
      <div className="apps-copy-row">
        <code className="apps-code" data-testid="app-redirect-uri">{props.redirectUri}</code>
        <button type="button" className="set-btn" onClick={() => void copy()} data-testid="app-redirect-copy">Copy</button>
      </div>
      <label className="apps-field" htmlFor={`${id}-cid`}>
        <span>Client ID</span>
        <input
          id={`${id}-cid`}
          className="set-input"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          value={clientId}
          data-testid="app-client-id"
          onChange={(e) => setClientId(e.currentTarget.value)}
        />
      </label>
      <label className="apps-field" htmlFor={`${id}-secret`}>
        <span>Client secret <span className="set-muted">(if it gave you one)</span></span>
        <input
          id={`${id}-secret`}
          className="set-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={1024}
          value={secret}
          data-testid="app-client-secret"
          onChange={(e) => setSecret(e.currentTarget.value)}
        />
      </label>
      <div className="apps-actions">
        <button type="submit" className="set-btn is-primary" disabled={busy || !clientId.trim()} data-testid="app-client-save">Save client</button>
        {props.configured && (
          <button type="button" className="set-btn is-danger" disabled={busy} onClick={() => void remove()} data-testid="app-client-remove">
            Remove client
          </button>
        )}
        {props.onCancel && <button type="button" className="set-btn" onClick={props.onCancel}>Cancel</button>}
      </div>
      {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
    </form>
  );
}
