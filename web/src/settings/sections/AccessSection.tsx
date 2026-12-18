// OWNER: Slice D. Settings > People & access (owner only): when to ask for sign-in, the owner's
// password, who may sign up, invite links, members, and the Google sign-in client. The Google client secret is write-only here: it is
// never prefilled, never echoed, and cleared from memory as soon as it is sent.
import { useEffect, useId, useState, type FormEvent } from 'react';
import { APP_NAME } from '../../../../shared/brand';
import { PAGES } from '../../../../shared/api';
import { PASSWORD_MAX_LENGTH, type AccessSettings, type InviteSummary, type SignInMode, type SignupPolicy } from '../../../../shared/auth';
import { ApiError } from '../../lib/api';
import { authApi, errorCode } from '../../lib/authApi';
import { navigate } from '../../lib/router';
import { useStore } from '../../lib/store';
import { refreshAuth } from '../../state/boot';
import { sessionStore } from '../../state/session';
import { SectionIntro, SetRow, findItem } from '../controls';
import './devices.css';

const S = 'access';
const DAY = 86_400_000;
const GOOGLE_ID_MAX = 200;
const GOOGLE_SECRET_MAX = 512;

type Msg = { text: string; error: boolean } | null;
type Update = (next: AccessSettings) => void;

const errText = (e: unknown) =>
  e instanceof ApiError ? e.message || 'That didn’t work. Try again in a moment.' : 'We couldn’t reach the server. Check your connection and try again.';

function expiresIn(at: number, now = Date.now()): string {
  const ms = at - now;
  if (ms <= 0) return 'Expired';
  if (ms < DAY) {
    const h = Math.max(1, Math.round(ms / 3_600_000));
    return `Expires in ${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.round(ms / DAY);
  return `Expires in ${d} day${d === 1 ? '' : 's'}`;
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** Copy text; says "Copied" for a moment. Falls back to selecting the given input. */
function useCopy(): [string | null, (text: string, key: string, input?: HTMLInputElement | null) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return undefined;
    const t = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  const copy = (text: string, key: string, input?: HTMLInputElement | null) => {
    const done = () => setCopied(key);
    const fallback = () => { input?.focus(); input?.select(); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  };
  return [copied, copy];
}

function CopyField(props: { value: string; label: string; testId: string; copyKey: string; copied: string | null; onCopy: ReturnType<typeof useCopy>[1] }) {
  const id = useId();
  let input: HTMLInputElement | null = null;
  return (
    <div className="sd-copy">
      <label className="set-sr" htmlFor={id}>{props.label}</label>
      <input
        id={id}
        ref={(el) => { input = el; }}
        className="set-input"
        readOnly
        value={props.value}
        onFocus={(e) => e.currentTarget.select()}
        data-testid={props.testId}
      />
      <button type="button" className="set-btn" onClick={() => props.onCopy(props.value, props.copyKey, input)} data-testid={`${props.testId}-copy`}>
        {props.copied === props.copyKey ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- when to ask for sign-in

const MODE_OPTIONS: { v: SignInMode; label: string; detail: string }[] = [
  { v: 'always', label: 'Always', detail: 'Everyone signs in, on every device.' },
  { v: 'home', label: 'Only away from home', detail: 'This computer and your home network open the notebook as you. Anyone else signs in.' },
  { v: 'never', label: 'Never', detail: 'Anyone who can open this address is signed in as you.' },
];

const MODE_SAVED: Record<SignInMode, string> = {
  always: 'Saved. Everyone signs in now.',
  home: 'Saved. This computer and your home network sign you in automatically.',
  never: 'Saved. Anyone who can open this address is signed in as you.',
};

function SignInModeRow({ data, update }: { data: AccessSettings; update: Update }) {
  const s = data.signIn;
  const shown = s.fromEnv ? s.mode : s.stored;
  const [value, setValue] = useState<SignInMode>(shown);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => { setValue(shown); }, [shown]);
  // "Always" with no password and no other way in would lock the owner out.
  const alwaysBlocked = !s.ownerHasPassword && !s.ownerOtherWayIn && shown !== 'always';

  const save = async (v: SignInMode) => {
    const before = value;
    setValue(v);
    setBusy(true);
    setMsg(null);
    try {
      update(await authApi.patchAccess({ signInMode: v, ...(v === 'never' ? { confirmNever: true } : {}) }));
      setConfirming(false);
      setMsg({ text: MODE_SAVED[v], error: false });
      void refreshAuth();
    } catch (e) {
      setValue(before);
      setMsg({ text: errText(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  const choose = (v: SignInMode) => {
    setMsg(null);
    if (v === 'never') { setConfirming(true); return; }
    setConfirming(false);
    void save(v);
  };

  return (
    <SetRow
      item={findItem(S, 'signInMode')}
      stacked
      hint="A password matters most when other people can reach this notebook. Pairing codes and invite links work in every mode."
    >
      {(ids) => (
        <div className="sd-block" data-testid="sign-in-mode">
          <fieldset className="sd-radios" disabled={s.fromEnv || busy} aria-labelledby={ids.labelId}>
            {MODE_OPTIONS.map((o) => (
              <label key={o.v} className="sd-radio sd-radio-detail">
                <input
                  type="radio"
                  name="access-sign-in-mode"
                  value={o.v}
                  checked={(confirming ? 'never' : value) === o.v}
                  disabled={s.fromEnv || (o.v === 'always' && alwaysBlocked)}
                  onChange={() => choose(o.v)}
                  data-testid={`sign-in-mode-${o.v}`}
                />
                <span>
                  <span className="sd-radio-label">{o.label}</span>
                  <span className="sd-radio-hint">{o.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {s.fromEnv && (
            <p className="set-muted" data-testid="sign-in-mode-env">Set by SIGN_IN_MODE on the server. Change it there.</p>
          )}
          {alwaysBlocked && !s.fromEnv && (
            <p className="set-muted" data-testid="sign-in-mode-needs-password">
              You don’t have a password, so “Always” would lock you out.{' '}
              <button type="button" className="set-link" onClick={() => navigate(PAGES.settings('devices'))}>Set a password</button> first.
            </p>
          )}
          {confirming && (
            <div className="sd-warning" role="group" aria-labelledby={`${ids.labelId}-never`} data-testid="sign-in-mode-never-warning">
              <p id={`${ids.labelId}-never`}>
                <strong>Anyone who can open this address will be you.</strong> They can read, change and delete every note,
                and change these settings. Choose this only if nobody else can reach this server.
              </p>
              <div className="set-actions">
                <button type="button" className="set-btn is-danger" disabled={busy} onClick={() => void save('never')} data-testid="sign-in-mode-never-confirm">
                  Sign everyone in as me
                </button>
                <button type="button" className="set-btn" disabled={busy} onClick={() => { setConfirming(false); setValue(shown); }} data-testid="sign-in-mode-never-cancel">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'} data-testid="sign-in-mode-message">{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- the owner's password

function OwnerPasswordRow({ data, update }: { data: AccessSettings; update: Update }) {
  const has = data.signIn.ownerHasPassword;
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const id = useId();

  const remove = async (e: FormEvent) => {
    e.preventDefault();
    if (!current) { setMsg({ text: 'Enter your current password first.', error: true }); return; }
    setBusy(true);
    setMsg(null);
    try {
      await authApi.removePassword({ currentPassword: current });
      setCurrent('');
      setOpen(false);
      update({ ...data, signIn: { ...data.signIn, ownerHasPassword: false } });
      const a = sessionStore.get().auth;
      if (a) sessionStore.patch({ auth: { ...a, hasPassword: false } });
      setMsg({ text: 'Password removed.', error: false });
      void authApi.access().then(update, () => {});
    } catch (e2) {
      setCurrent('');
      setMsg({ text: errorCode(e2) === 'wrong_password' ? 'That isn’t your current password.' : errText(e2), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetRow
      item={findItem(S, 'ownerPassword')}
      stacked
      hint={has
        ? 'You can sign in with your email and password from anywhere.'
        : 'You don’t have a password. Add one to sign in from other places.'}
    >
      {() => (
        <div className="sd-block" data-testid="owner-password">
          {has ? (
            !open ? (
              <div className="set-actions">
                <button type="button" className="set-btn" onClick={() => { setOpen(true); setMsg(null); }} data-testid="owner-password-remove-open">
                  Remove password…
                </button>
              </div>
            ) : (
              <form className="set-own" onSubmit={remove} noValidate data-testid="owner-password-remove-form">
                <label className="set-field" htmlFor={`${id}-cur`}>
                  <span>Current password</span>
                  <input
                    id={`${id}-cur`}
                    className="set-input"
                    type="password"
                    autoComplete="current-password"
                    maxLength={PASSWORD_MAX_LENGTH}
                    value={current}
                    onChange={(e) => setCurrent(e.currentTarget.value)}
                    data-testid="owner-password-current"
                  />
                </label>
                <div className="set-actions">
                  <button type="submit" className="set-btn is-danger" disabled={busy} data-testid="owner-password-remove">Remove password</button>
                  <button type="button" className="set-btn" onClick={() => { setOpen(false); setCurrent(''); setMsg(null); }}>Cancel</button>
                </div>
              </form>
            )
          ) : (
            <div className="set-actions">
              <button type="button" className="set-btn" onClick={() => navigate(PAGES.settings('devices'))} data-testid="owner-password-set">
                Set a password
              </button>
            </div>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'} data-testid="owner-password-message">{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- sign-ups

function SignupsRow({ data, update }: { data: AccessSettings; update: Update }) {
  const [value, setValue] = useState<SignupPolicy>(data.storedSignups);
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => { setValue(data.storedSignups); }, [data.storedSignups]);

  const choose = async (v: SignupPolicy) => {
    const before = value;
    setValue(v);
    setMsg(null);
    try {
      update(await authApi.patchAccess({ signups: v }));
      setMsg({ text: v === 'open' ? 'Anyone with the link can now create an account.' : 'Only people you invite can create an account now.', error: false });
      void refreshAuth();
    } catch (e) {
      setValue(before);
      setMsg({ text: errText(e), error: true });
    }
  };

  const options: { v: SignupPolicy; label: string }[] = [
    { v: 'open', label: 'Anyone with the link can sign up' },
    { v: 'invite', label: 'Invite only' },
  ];

  return (
    <SetRow
      item={findItem(S, 'signups')}
      stacked
      hint={`Existing accounts can always sign in. This decides who can create a new one on this ${APP_NAME}.`}
    >
      {(ids) => (
        <div className="sd-block">
          <fieldset className="sd-radios" disabled={data.signupsForcedOpen} aria-labelledby={ids.labelId}>
            {options.map((o) => (
              <label key={o.v} className="sd-radio">
                <input
                  type="radio"
                  name="access-signups"
                  value={o.v}
                  checked={value === o.v}
                  disabled={data.signupsForcedOpen}
                  onChange={() => void choose(o.v)}
                  data-testid={`access-signups-${o.v}`}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </fieldset>
          {data.signupsForcedOpen && (
            <p className="set-muted" data-testid="access-signups-forced">
              Sign-ups stay open while developer sign-in is on. This choice takes effect once it’s off.
            </p>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- invites

function InvitesRow({ data, update }: { data: AccessSettings; update: Update }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ url: string; email: string | null } | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [copied, copy] = useCopy();
  const id = useId();
  const now = Date.now();
  const pending = data.invites.filter((i) => !i.usedAt && i.expiresAt > now);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const v = email.trim();
    if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { setMsg({ text: 'That email address doesn’t look right. Leave it empty for a link anyone can use.', error: true }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const res = await authApi.createInvite({ email: v || null });
      update({ ...data, invites: [res.invite, ...data.invites.filter((i) => i.id !== res.invite.id)] });
      setCreated({ url: res.url, email: res.invite.email });
      setEmail('');
    } catch (e2) {
      setMsg({ text: errText(e2), error: true });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (inv: InviteSummary) => {
    setMsg(null);
    try {
      await authApi.deleteInvite(inv.id);
      update({ ...data, invites: data.invites.filter((i) => i.id !== inv.id) });
      setMsg({ text: 'Invite revoked. That link no longer works.', error: false });
    } catch (e) {
      setMsg({ text: errText(e), error: true });
    }
  };

  return (
    <SetRow
      item={findItem(S, 'invites')}
      stacked
      hint="An invite link creates one account, even while sign-ups are invite only. Tie it to an email address to make sure only that person can use it."
    >
      {() => (
        <div className="sd-block">
          <form className="set-inline-form" onSubmit={create} noValidate>
            <label className="set-sr" htmlFor={`${id}-email`}>Email for the invite (optional)</label>
            <input
              id={`${id}-email`}
              className="set-input"
              type="email"
              inputMode="email"
              autoComplete="off"
              placeholder="Email (optional)"
              value={email}
              onChange={(e) => setEmail(e.currentTarget.value)}
              data-testid="invite-email"
            />
            <button type="submit" className="set-btn is-primary" disabled={busy} data-testid="invite-create">
              {busy ? 'Creating…' : 'Create invite link'}
            </button>
          </form>
          {created && (
            <div className="sd-new-link" data-testid="invite-created">
              <p className="set-muted">
                {created.email ? <>Invite link for <strong>{created.email}</strong>.</> : 'Invite link for anyone who has it.'}{' '}
                Copy it now: it isn’t shown again. It works once, for 7 days.
              </p>
              <CopyField value={created.url} label="Invite link" testId="invite-url" copyKey="invite" copied={copied} onCopy={copy} />
              <div className="set-actions">
                <button type="button" className="set-link" onClick={() => setCreated(null)} data-testid="invite-created-done">Done</button>
              </div>
            </div>
          )}
          {pending.length > 0 ? (
            <ul className="sd-list" aria-label="Pending invites">
              {pending.map((inv) => (
                <li key={inv.id} className="sd-device" data-testid="invite-row">
                  <div className="sd-device-main">
                    <p className="sd-device-name">{inv.email ?? 'Anyone with the link'}</p>
                    <p className="sd-device-meta">Created {day(inv.createdAt)} · {expiresIn(inv.expiresAt, now)}</p>
                  </div>
                  <div className="sd-device-tools">
                    <button type="button" className="set-btn" onClick={() => void revoke(inv)} data-testid="invite-revoke" aria-label={`Revoke invite for ${inv.email ?? 'anyone with the link'}`}>
                      Revoke
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="set-muted" data-testid="invites-empty">No invites waiting.</p>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- members

function MembersRow({ data }: { data: AccessSettings }) {
  return (
    <SetRow item={findItem(S, 'members')} stacked hint={`Everyone with an account on this ${APP_NAME}. Each person’s notes are private to them.`}>
      {() => (
        <ul className="sd-list" aria-label="Members">
          {data.members.map((m) => (
            <li key={m.id} className="sd-device" data-testid="member-row">
              <div className="sd-device-main">
                <p className="sd-device-name">
                  <span>{m.displayName || m.email}</span>
                  {m.role === 'owner' && <span className="set-tag">Owner</span>}
                </p>
                <p className="sd-device-meta">
                  {m.displayName ? <>{m.email} · </> : null}Joined {day(m.createdAt)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- Google client

function GoogleRow({ data, update }: { data: AccessSettings; update: Update }) {
  const g = data.google;
  const [clientId, setClientId] = useState(g.clientId ?? '');
  // Write-only: starts empty, cleared after every send.
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [copied, copy] = useCopy();
  const id = useId();
  useEffect(() => { setClientId(g.clientId ?? ''); }, [g.clientId]);

  const fromEnv = g.source === 'env';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const cid = clientId.trim();
    const sec = secret.trim();
    if (!cid) { setMsg({ text: 'Paste the client ID from Google Cloud.', error: true }); return; }
    if (cid.length > GOOGLE_ID_MAX) { setMsg({ text: 'That client ID is too long.', error: true }); return; }
    if (!sec) {
      setMsg({ text: g.hasSecret ? 'Paste the client secret again to save a change.' : 'Paste the client secret from Google Cloud.', error: true });
      return;
    }
    if (sec.length > GOOGLE_SECRET_MAX) { setMsg({ text: 'That client secret is too long.', error: true }); return; }
    setSecret('');
    setBusy(true);
    setMsg(null);
    try {
      update(await authApi.putGoogle({ clientId: cid, clientSecret: sec }));
      setMsg({ text: 'Saved. “Continue with Google” now shows on the sign-in page.', error: false });
      void refreshAuth();
    } catch (e2) {
      setMsg({ text: errorCode(e2) === 'google_env' ? 'Google sign-in is set in the server environment, so it can’t be changed here.' : errText(e2), error: true });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMsg(null);
    setSecret('');
    try {
      update(await authApi.deleteGoogle());
      setMsg({ text: 'Removed. Google sign-in is off.', error: false });
      void refreshAuth();
    } catch (e2) {
      setMsg({ text: errorCode(e2) === 'google_env' ? 'Google sign-in is set in the server environment, so it can’t be changed here.' : errText(e2), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetRow
      item={findItem(S, 'googleClient')}
      stacked
      hint={fromEnv
        ? undefined
        : <>Let people sign in with Google. Create an OAuth client (type “Web application”) in Google Cloud and add the redirect URI below to it.</>}
    >
      {() => (
        <div className="sd-block">
          {fromEnv ? (
            <div className="sd-block" data-testid="google-env">
              <p className="set-muted">Set in the server environment (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). Change it there.</p>
              {g.clientId && <p className="sd-mono">Client ID: {g.clientId}</p>}
              <CopyField value={g.redirectUri} label="Redirect URI" testId="google-redirect" copyKey="redirect" copied={copied} onCopy={copy} />
            </div>
          ) : (
            <form className="set-own sd-google" onSubmit={save} noValidate data-testid="google-form">
              <p className="set-muted" data-testid="google-state">
                {g.source === 'settings' ? 'Google sign-in is on.' : 'Google sign-in is off.'}
              </p>
              <div className="set-field">
                <span>Redirect URI</span>
                <CopyField value={g.redirectUri} label="Redirect URI" testId="google-redirect" copyKey="redirect" copied={copied} onCopy={copy} />
              </div>
              <label className="set-field" htmlFor={`${id}-cid`}>
                <span>Client ID</span>
                <input
                  id={`${id}-cid`}
                  className="set-input"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={GOOGLE_ID_MAX}
                  value={clientId}
                  onChange={(e) => setClientId(e.currentTarget.value)}
                  data-testid="google-client-id"
                />
              </label>
              <label className="set-field" htmlFor={`${id}-sec`}>
                <span>
                  Client secret
                  {g.hasSecret && <span className="sd-saved" data-testid="google-secret-saved">Saved</span>}
                </span>
                <input
                  id={`${id}-sec`}
                  className="set-input"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={GOOGLE_SECRET_MAX}
                  placeholder={g.hasSecret ? 'Paste it again to change the client' : ''}
                  value={secret}
                  onChange={(e) => setSecret(e.currentTarget.value)}
                  data-testid="google-client-secret"
                />
              </label>
              <p className="set-muted">The secret is stored encrypted on the server and never shown again.</p>
              <div className="set-actions">
                <button type="submit" className="set-btn is-primary" disabled={busy} data-testid="google-save">Save</button>
                {g.source === 'settings' && (
                  <button type="button" className="set-btn is-danger" disabled={busy} onClick={() => void remove()} data-testid="google-remove">Remove</button>
                )}
              </div>
            </form>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- section

export function AccessSection() {
  // Known members never ask the server; anyone else asks, and a 403 means "not the owner".
  const member = useStore(sessionStore, (s) => s.auth?.role === 'member');
  const [data, setData] = useState<AccessSettings | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'denied' | 'error'>(member ? 'denied' : 'loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (member) { setState('denied'); return undefined; }
    let live = true;
    setState('loading');
    authApi.access().then(
      (d) => { if (live) { setData(d); setState('ready'); } },
      (e: unknown) => {
        if (!live) return;
        setState(e instanceof ApiError && (e.status === 403 || e.code === 'owner_only') ? 'denied' : 'error');
      },
    );
    return () => { live = false; };
  }, [member, attempt]);

  if (state === 'denied') {
    return <p className="set-muted" data-testid="access-owner-only">Only the owner can change who can sign in.</p>;
  }
  if (state === 'error') {
    return (
      <p className="set-error" role="alert">
        People & access didn’t load. <button type="button" className="set-link" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </p>
    );
  }
  if (state === 'loading' || !data) return <p className="set-muted">Loading…</p>;

  return (
    <>
      <SectionIntro>You own this {APP_NAME}. Decide who can create an account and how people sign in.</SectionIntro>
      <SignInModeRow data={data} update={setData} />
      <OwnerPasswordRow data={data} update={setData} />
      <SignupsRow data={data} update={setData} />
      <InvitesRow data={data} update={setData} />
      <MembersRow data={data} />
      <GoogleRow data={data} update={setData} />
    </>
  );
}
