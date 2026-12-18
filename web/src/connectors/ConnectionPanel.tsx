// OWNER: Slice E (web connect apps). One connection: what the AI may do there, its tools,
// refresh and disconnect.
import { useState } from 'react';
import type { ConnectionAccess, ConnectionView, ToolEffect } from '../../../shared/connectors';
import { AI_CALL_NAME } from '../../../shared/brand';
import { connectorsApi, connectorErrorText } from '../lib/connectorsApi';
import type { AppsContext } from './types';

const ACCESS: { value: ConnectionAccess; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'read', label: 'Read only' },
  { value: 'write', label: 'Read & write' },
];

const ACCESS_HINT: Record<ConnectionAccess, string> = {
  off: `Connected, but ${AI_CALL_NAME} won't use it.`,
  read: `${AI_CALL_NAME} can look things up there. It won't change anything.`,
  write: `${AI_CALL_NAME} can also make changes there, and asks you first every time.`,
};

export const EFFECT_LABEL: Record<ToolEffect, string> = {
  read: 'Reads',
  write: 'Makes changes',
  destructive: 'Deletes',
};

export function ConnectionPanel(props: { connection: ConnectionView; ctx: AppsContext }) {
  const c = props.connection;
  const { ctx } = props;
  const [busy, setBusy] = useState<null | 'access' | 'refresh' | 'disconnect'>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const connected = c.status === 'connected';

  const setAccess = async (access: ConnectionAccess) => {
    if (access === c.access || busy) return;
    setBusy('access');
    setError(null);
    ctx.upsertConnection({ ...c, access });
    try {
      const { connection } = await connectorsApi.setAccess(c.id, access);
      ctx.upsertConnection(connection);
    } catch (err) {
      ctx.upsertConnection(c);
      setError(connectorErrorText(err, 'That did not save. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    setBusy('refresh');
    setError(null);
    try {
      const { connection } = await connectorsApi.refreshTools(c.id);
      ctx.upsertConnection(connection);
      ctx.notify(`Refreshed ${c.name}'s tools.`);
    } catch (err) {
      setError(connectorErrorText(err, 'The tools could not be refreshed. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    setError(null);
    try {
      await connectorsApi.disconnect(c.id);
      ctx.removeConnection(c.id);
      ctx.notify(`Disconnected ${c.name}.`);
    } catch (err) {
      setError(connectorErrorText(err, 'That did not disconnect. Try again.'));
      setBusy(null);
    }
  };

  return (
    <div className="apps-panel" data-testid="app-connection">
      {connected && (
        <>
          <div className="apps-access">
            <span className="apps-access-label" id={`apps-access-${c.id}`}>What {AI_CALL_NAME} may do</span>
            <div className="set-choice" role="radiogroup" aria-labelledby={`apps-access-${c.id}`}>
              {ACCESS.map((o) => (
                <label key={o.value} className={`set-choice-opt${o.value === c.access ? ' is-on' : ''}`}>
                  <input
                    type="radio"
                    name={`apps-access-${c.id}`}
                    value={o.value}
                    checked={o.value === c.access}
                    disabled={busy === 'access'}
                    onChange={() => void setAccess(o.value)}
                    data-testid={`app-access-${o.value}`}
                  />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
            <p className="apps-hint">{ACCESS_HINT[c.access]}</p>
          </div>

          {c.tools.length > 0 ? (
            <details className="apps-tools-wrap">
              <summary>
                {c.tools.length} {c.tools.length === 1 ? 'tool' : 'tools'}
                {' · '}
                {c.tools.filter((t) => t.exposed).length} offered to {AI_CALL_NAME}
              </summary>
              <ul className="apps-tools">
                {c.tools.map((t) => (
                  <li key={t.name} className={`apps-tool${t.exposed ? '' : ' is-off'}`} data-testid="app-tool" data-tool={t.name}>
                    <div className="apps-tool-head">
                      <span className="apps-tool-name">{t.title || t.name}</span>
                      <span className={`apps-tag is-${t.effect}`}>{EFFECT_LABEL[t.effect]}</span>
                      {t.exposed && !t.autoRun && <span className="apps-tag is-asks" data-testid="app-tool-asks">Asks first</span>}
                      {!t.exposed && <span className="apps-tag">Not offered</span>}
                    </div>
                    {t.description && <p className="apps-tool-desc">{t.description}</p>}
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <p className="apps-hint">No tools listed yet.</p>
          )}
        </>
      )}

      {c.lastError && c.status === 'error' && <p className="set-error" data-testid="app-last-error">{c.lastError}</p>}

      <div className="apps-actions">
        {c.status !== 'needs_auth' && (
          <button type="button" className="set-btn" disabled={!!busy} onClick={() => void refresh()} data-testid="app-refresh">
            {busy === 'refresh' ? 'Refreshing…' : 'Refresh tools'}
          </button>
        )}
        {confirming ? (
          <span className="apps-confirm" role="group" aria-label={`Disconnect ${c.name}?`}>
            <span>Disconnect {c.name}?</span>
            <button type="button" className="set-btn is-danger" disabled={!!busy} onClick={() => void disconnect()} data-testid="app-disconnect-confirm">
              Disconnect
            </button>
            <button type="button" className="set-btn" onClick={() => setConfirming(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className="set-btn is-danger" disabled={!!busy} onClick={() => setConfirming(true)} data-testid="app-disconnect">
            Disconnect
          </button>
        )}
      </div>
      {error && <p className="set-error" role="alert">{error}</p>}
    </div>
  );
}
