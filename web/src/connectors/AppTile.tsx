// OWNER: Slice E (web connect apps). One app: monogram tile (no vendor logos or artwork), status,
// and the next step for its sign-in kind.
import { useState } from 'react';
import type { ConnectionView } from '../../../shared/connectors';
import { safeUrl } from '../../../shared/url';
import { connectorsApi, connectorErrorText } from '../lib/connectorsApi';
import { ClientForm } from './ClientForm';
import { ConnectionPanel } from './ConnectionPanel';
import { TokenForm } from './TokenForm';
import { startConnectPopup, type ConnectPopup } from './popup';
import type { AppItem, AppsContext } from './types';

type Form = null | 'token' | 'client';

function StatusPill({ connection }: { connection: ConnectionView | null }) {
  if (!connection) return null;
  if (connection.status === 'connected') {
    return (
      <span className="apps-pill is-ok" data-testid="app-status">
        Connected{connection.accountLabel ? <> · {connection.accountLabel}</> : null}
      </span>
    );
  }
  if (connection.status === 'needs_auth') return <span className="apps-pill is-warn" data-testid="app-status">Needs sign-in</span>;
  return <span className="apps-pill is-error" data-testid="app-status" title={connection.lastError ?? undefined}>Error</span>;
}

export function AppMonogram({ item }: { item: Pick<AppItem, 'monogram' | 'ink'> }) {
  return (
    <span className="apps-mono" data-ink={item.ink} aria-hidden="true">{item.monogram}</span>
  );
}

export function AppTile(props: { item: AppItem; connection: ConnectionView | null; ctx: AppsContext }) {
  const { item, connection, ctx } = props;
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const docsUrl = safeUrl(item.docsUrl);

  const status = connection?.status ?? 'none';
  const isOAuth = item.auth === 'oauth';
  const needsClient = isOAuth && item.clientRegistration === 'manual' && !item.clientConfigured;
  const oauthBlocked = isOAuth && !ctx.oauthAvailable;
  const canSignIn = isOAuth && !needsClient && !oauthBlocked;
  const canPaste = !!item.pasteToken && (item.auth === 'token' || item.auth === 'oauth' || item.auth === 'custom');
  const showConnectActions = !connection || connection.status === 'needs_auth';

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // Open the window inside the click so popup blockers allow it; custom servers may not need one.
    const popup: ConnectPopup | null = isOAuth ? startConnectPopup() : null;
    try {
      const r = await connectorsApi.connect(item.id);
      if (r.status === 'connected') {
        popup?.cancel();
        ctx.upsertConnection(r.connection);
        ctx.notify(`${item.name} is connected.`);
      } else if (r.status === 'authorize') {
        const how = (popup ?? startConnectPopup()).go(r.authorizationUrl);
        if (how === 'popup') ctx.notify(`Finish signing in to ${item.name} in the new window.`);
      } else {
        popup?.cancel();
        if (ctx.isOwner) setForm('client');
        else setError(`Ask the owner to add a client for ${item.name}.`);
        void ctx.refetch();
      }
    } catch (err) {
      popup?.cancel();
      setError(connectorErrorText(err, `${item.name} could not be connected. Try again.`));
    } finally {
      setBusy(false);
    }
  };

  const pasteToken = async (token: string) => {
    setError(null);
    try {
      const { connection: c } = await connectorsApi.pasteToken(item.id, token);
      ctx.upsertConnection(c);
      setForm(null);
      ctx.notify(`${item.name} is connected.`);
    } catch (err) {
      setError(connectorErrorText(err, `${item.name} could not be connected. Try again.`));
    }
  };

  const removeCustom = async () => {
    setBusy(true);
    setError(null);
    try {
      await connectorsApi.removeCustom(item.id);
      ctx.notify(`Removed ${item.name}.`);
      await ctx.refetch();
    } catch (err) {
      setError(connectorErrorText(err, 'That server could not be removed. Try again.'));
      setBusy(false);
    }
  };

  const signInLabel = status === 'needs_auth' ? 'Sign in again' : 'Sign in';

  return (
    <li className={`apps-tile${connection ? ' is-connected' : ''}`} data-testid="app-tile" data-connector={item.id} data-status={status}>
      <div className="apps-tile-row">
        <AppMonogram item={item} />
        <div className="apps-tile-text">
          <div className="apps-tile-head">
            <h4 className="apps-tile-name">{item.name}</h4>
            <StatusPill connection={connection} />
            {!item.reviewed && <span className="apps-pill is-unreviewed" data-testid="app-unreviewed">Unreviewed</span>}
          </div>
          <p className="apps-tile-desc">{item.description}</p>
          {item.url && <p className="apps-tile-url"><code>{item.url}</code></p>}
          {docsUrl && (
            <a className="apps-docs" href={docsUrl} target="_blank" rel="noreferrer noopener" data-testid="app-docs">
              About this app
            </a>
          )}
        </div>
      </div>

      {showConnectActions && form === null && (
        <div className="apps-actions">
          {item.auth === 'none' && (
            <button type="button" className="set-btn is-primary" disabled={busy} onClick={() => void connect()} data-testid="app-turn-on">
              Turn on
            </button>
          )}
          {item.auth === 'custom' && (
            <button type="button" className="set-btn is-primary" disabled={busy} onClick={() => void connect()} data-testid="app-connect">
              {status === 'needs_auth' ? 'Sign in again' : 'Connect'}
            </button>
          )}
          {canSignIn && (
            <button type="button" className="set-btn is-primary" disabled={busy} onClick={() => void connect()} data-testid="app-signin">
              {busy ? 'Opening…' : signInLabel}
            </button>
          )}
          {needsClient && ctx.isOwner && !oauthBlocked && (
            <button type="button" className="set-btn" onClick={() => setForm('client')} data-testid="app-add-client">Add a client</button>
          )}
          {canPaste && (
            <button type="button" className="set-btn" onClick={() => setForm('token')} data-testid="app-paste-token">
              {item.auth === 'oauth' || item.auth === 'custom' ? 'Use a token instead' : 'Paste a token'}
            </button>
          )}
        </div>
      )}

      {showConnectActions && needsClient && !ctx.isOwner && (
        <p className="apps-hint" data-testid="app-ask-owner">Ask the owner to add a client for {item.name}.</p>
      )}
      {showConnectActions && oauthBlocked && (
        <p className="apps-hint" data-testid="app-https-note">
          Signing in to {item.name} needs this site to use HTTPS{canPaste ? '. You can paste a token instead.' : '.'}
        </p>
      )}

      {form === 'token' && item.pasteToken && (
        <TokenForm
          appName={item.name}
          label={item.pasteToken.label}
          hint={item.pasteToken.hint}
          helpUrl={item.pasteToken.helpUrl}
          onSubmit={pasteToken}
          onCancel={() => { setForm(null); setError(null); }}
        />
      )}
      {form === 'client' && ctx.isOwner && (
        <ClientForm
          connectorId={item.id}
          appName={item.name}
          redirectUri={ctx.redirectUri}
          configured={item.clientConfigured}
          onSaved={() => { setForm(null); void ctx.refetch(); }}
          onCancel={() => setForm(null)}
        />
      )}

      {connection && <ConnectionPanel connection={connection} ctx={ctx} />}

      {ctx.isOwner && isOAuth && item.clientRegistration === 'manual' && item.clientConfigured && form === null && (
        <div className="apps-owner-row">
          <button type="button" className="set-link" onClick={() => setForm('client')} data-testid="app-edit-client">Change client</button>
        </div>
      )}

      {item.auth === 'custom' && ctx.isOwner && (
        <div className="apps-owner-row">
          {confirmRemove ? (
            <span className="apps-confirm" role="group" aria-label={`Remove ${item.name}?`}>
              <span>Remove {item.name} for everyone? Anyone connected is disconnected.</span>
              <button type="button" className="set-btn is-danger" disabled={busy} onClick={() => void removeCustom()} data-testid="app-remove-custom-confirm">
                Remove
              </button>
              <button type="button" className="set-btn" onClick={() => setConfirmRemove(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" className="set-link is-danger" onClick={() => setConfirmRemove(true)} data-testid="app-remove-custom">
              Remove server
            </button>
          )}
        </div>
      )}

      {error && <p className="set-error" role="alert" data-testid="app-error">{error}</p>}
    </li>
  );
}
