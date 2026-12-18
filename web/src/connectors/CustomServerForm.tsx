// OWNER: Slice E (web connect apps). Owner only: add an MCP server that isn't in the reviewed list.
import { useId, useState, type FormEvent } from 'react';
import type { CustomServerView } from '../../../shared/connectors';
import { connectorsApi, connectorErrorText } from '../lib/connectorsApi';

export function CustomServerForm(props: { onAdded(server: CustomServerView): void }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    const u = url.trim();
    if (!n || !u || busy) return;
    if (!/^https:\/\//i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u)) {
      setError(connectorErrorText('bad_url'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { server } = await connectorsApi.addCustom({ name: n, url: u });
      setName('');
      setUrl('');
      props.onAdded(server);
    } catch (err) {
      setError(connectorErrorText(err, 'That server could not be added. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="apps-form apps-custom-form" onSubmit={submit} data-testid="apps-custom-form" aria-label="Add a custom server">
      <p className="apps-hint apps-unreviewed-note" data-testid="apps-custom-note">
        Unreviewed: every action asks you first, reading included.
      </p>
      <div className="apps-custom-fields">
        <label className="apps-field" htmlFor={`${id}-name`}>
          <span>Name</span>
          <input
            id={`${id}-name`}
            className="set-input"
            maxLength={60}
            value={name}
            data-testid="apps-custom-name"
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <label className="apps-field" htmlFor={`${id}-url`}>
          <span>Server address</span>
          <input
            id={`${id}-url`}
            className="set-input"
            type="url"
            inputMode="url"
            placeholder="https://example.com/mcp"
            spellCheck={false}
            maxLength={2048}
            value={url}
            data-testid="apps-custom-url"
            onChange={(e) => setUrl(e.currentTarget.value)}
          />
        </label>
      </div>
      <div className="apps-actions">
        <button type="submit" className="set-btn" disabled={busy || !name.trim() || !url.trim()} data-testid="apps-custom-add">
          {busy ? 'Adding…' : 'Add server'}
        </button>
      </div>
      {error && <p className="set-error" role="alert">{error}</p>}
    </form>
  );
}
