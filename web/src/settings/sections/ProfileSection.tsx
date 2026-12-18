// OWNER: S14 settings-memory. Name, email, own AI connection, AI engine (owner only), sign out, delete account.
import { useEffect, useState, type FormEvent } from 'react';
import { useStore } from '../../lib/store';
import { api, ApiError } from '../../lib/api';
import { navigate } from '../../lib/router';
import { sessionStore } from '../../state/session';
import { PAGES } from '../../../../shared/api';
import { AI_CALL_NAME, APP_NAME } from '../../../../shared/brand';
import { DISPLAY_NAME_MAX } from '../../../../server/settings/contract';
import { SetRow, findItem } from '../controls';
import { patchSettings, settingsApi, settingsStore } from '../settingsStore';
import { AiEngineRow } from './AiEngineRow';

const S = 'profile';
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'That did not save. Check your connection and try again.');

function NameRow() {
  const data = useStore(settingsStore, (s) => s.data);
  const saved = data?.profile.displayName ?? '';
  const [name, setName] = useState(saved);
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => { setName(saved); }, [saved]);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (name.trim() === saved) return;
    setStatus(null);
    try {
      await patchSettings({ displayName: name.trim() || null });
      setStatus('Saved');
    } catch (err) {
      setStatus(errText(err));
    }
  };

  return (
    <SetRow item={findItem(S, 'displayName')} hint={`${AI_CALL_NAME} uses it now and then, and it shows on pages you share.`}>
      {(ids) => (
        <form className="set-inline-form" onSubmit={save}>
          <input
            className="set-input"
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            value={name}
            maxLength={DISPLAY_NAME_MAX}
            autoComplete="name"
            data-testid="set-displayName"
            onChange={(e) => { setName(e.currentTarget.value); setStatus(null); }}
            onBlur={() => { void save(); }}
          />
          {status && <span className="set-status" role="status">{status}</span>}
        </form>
      )}
    </SetRow>
  );
}

function OwnKeyRow() {
  const data = useStore(settingsStore, (s) => s.data);
  const own = data?.ownAi ?? { hasKey: false, keyHint: null, baseUrl: null, model: null };
  const [replacing, setReplacing] = useState(false);
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(own.baseUrl ?? '');
  const [model, setModel] = useState(own.model ?? '');
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setBaseUrl(own.baseUrl ?? ''); setModel(own.model ?? ''); }, [own.baseUrl, own.model]);

  const showKeyInput = !own.hasKey || replacing;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const patch: Parameters<typeof patchSettings>[0] = { openaiBaseUrl: baseUrl.trim() || null, openaiModel: model.trim() || null };
      if (showKeyInput) {
        if (!key.trim()) { setMsg({ text: 'Paste a key first.', error: true }); return; }
        patch.openaiKey = key.trim();
      }
      await patchSettings(patch);
      setKey(''); setReplacing(false);
      setMsg({ text: 'Saved. Your requests now use your own key.', error: false });
    } catch (err) {
      setMsg({ text: errText(err), error: true });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true); setMsg(null);
    try {
      await patchSettings({ openaiKey: null });
      setKey(''); setReplacing(false);
      setMsg({ text: `Removed. ${APP_NAME} uses this server's own connection again.`, error: false });
    } catch (err) {
      setMsg({ text: errText(err), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetRow
      item={findItem(S, 'ownKey')}
      stacked
      hint={<>Optional. Use your own key for any OpenAI-compatible service. It is kept on the server, used only for your requests, and never shown again.</>}
    >
      {(ids) => (
        <form className="set-own" onSubmit={save} aria-labelledby={ids.labelId} data-testid="set-ownKey">
          {own.hasKey && !replacing && (
            <p className="set-own-state" data-testid="own-key-state">
              Your own key is in use{own.keyHint ? <>, ending <code>{own.keyHint}</code></> : null}.
            </p>
          )}
          {showKeyInput && (
            <label className="set-field">
              <span>API key</span>
              <input
                className="set-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                data-testid="own-key-input"
                onChange={(e) => setKey(e.currentTarget.value)}
              />
            </label>
          )}
          <label className="set-field">
            <span>Service address <span className="set-muted">(optional)</span></span>
            <input
              className="set-input"
              type="url"
              inputMode="url"
              placeholder="This server's endpoint"
              spellCheck={false}
              value={baseUrl}
              data-testid="own-baseurl-input"
              onChange={(e) => setBaseUrl(e.currentTarget.value)}
            />
          </label>
          <label className="set-field">
            <span>Model <span className="set-muted">(optional)</span></span>
            <input
              className="set-input"
              placeholder={data?.serverAi.model ?? 'Server default'}
              spellCheck={false}
              value={model}
              data-testid="own-model-input"
              onChange={(e) => setModel(e.currentTarget.value)}
            />
          </label>
          <div className="set-actions">
            <button type="submit" className="set-btn is-primary" disabled={busy} data-testid="own-key-save">
              {showKeyInput ? 'Save key' : 'Save changes'}
            </button>
            {own.hasKey && !replacing && (
              <button type="button" className="set-btn" onClick={() => setReplacing(true)}>Replace key</button>
            )}
            {replacing && (
              <button type="button" className="set-btn" onClick={() => { setReplacing(false); setKey(''); }}>Cancel</button>
            )}
            {own.hasKey && (
              <button type="button" className="set-btn is-danger" onClick={remove} disabled={busy} data-testid="own-key-remove">Remove key</button>
            )}
          </div>
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
        </form>
      )}
    </SetRow>
  );
}

function SignOutRow() {
  const signOut = async () => {
    try { await api.signout(); } catch { /* the cookie may already be gone */ }
    sessionStore.patch({ status: 'signedOut', user: null });
    navigate(PAGES.signin, { replace: true });
  };
  const auto = useStore(sessionStore, (s) => s.auth?.autoSignIn === true);
  if (auto) {
    return (
      <SetRow item={findItem(S, 'signOut')} hint="Change when to ask for sign-in under People & access.">
        {() => <span className="set-value" data-testid="set-auto-signin">This device signs you in automatically.</span>}
      </SetRow>
    );
  }
  return (
    <SetRow item={findItem(S, 'signOut')} hint="Notes on this device stay saved for next time.">
      {() => <button type="button" className="set-btn" onClick={signOut} data-testid="set-signout">Sign out</button>}
    </SetRow>
  );
}

function DeleteRow({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true); setErr(null);
    try {
      await settingsApi.deleteAccount(typed.trim());
      sessionStore.patch({ status: 'signedOut', user: null });
      navigate(PAGES.signin, { replace: true });
    } catch (e2) {
      setErr(errText(e2));
      setBusy(false);
    }
  };

  return (
    <SetRow item={findItem(S, 'deleteAccount')} stacked hint="Removes every note, margin note, chat, reviewer, image and About you item. This cannot be undone.">
      {() => !open ? (
        <button type="button" className="set-btn is-danger" onClick={() => setOpen(true)} data-testid="set-delete-open">Delete account…</button>
      ) : (
        <form className="set-own" onSubmit={confirm}>
          <label className="set-field">
            <span>Type <strong>{email}</strong> to confirm</span>
            <input
              className="set-input"
              autoComplete="off"
              value={typed}
              data-testid="set-delete-email"
              onChange={(e) => setTyped(e.currentTarget.value)}
            />
          </label>
          <div className="set-actions">
            <button type="button" className="set-btn" onClick={() => { setOpen(false); setTyped(''); }}>Keep my account</button>
            <button type="submit" className="set-btn is-danger" disabled={!matches || busy} data-testid="set-delete-confirm">Delete everything</button>
          </div>
          {err && <p className="set-error" role="alert">{err}</p>}
        </form>
      )}
    </SetRow>
  );
}

export function ProfileSection() {
  const data = useStore(settingsStore, (s) => s.data);
  if (!data) return <p className="set-muted">Loading…</p>;
  return (
    <>
      <NameRow />
      <SetRow item={findItem(S, 'email')}>
        {() => <span className="set-value" data-testid="set-email">{data.profile.email}</span>}
      </SetRow>
      <OwnKeyRow />
      <AiEngineRow />
      <SignOutRow />
      <DeleteRow email={data.profile.email} />
    </>
  );
}
