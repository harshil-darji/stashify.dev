// OWNER: Slice D. Settings > Sign-in & devices: a password, a pairing code for another
// device, and every device signed in to this account (rename, sign out, sign out the rest).
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { APP_NAME } from '../../../../shared/brand';
import { PAGES } from '../../../../shared/api';
import {
  PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type Device, type PairingCodeResponse, type SignInMethod,
} from '../../../../shared/auth';
import { ApiError } from '../../lib/api';
import { authApi, errorCode } from '../../lib/authApi';
import { navigate } from '../../lib/router';
import { useStore } from '../../lib/store';
import { markSignedOut, refreshAuth } from '../../state/boot';
import { sessionStore } from '../../state/session';
import { signOut } from '../../pages/SignIn';
import { SetRow, findItem } from '../controls';
import './devices.css';

const S = 'devices';
const DEVICE_NAME_MAX = 60;

const METHOD_LABEL: Record<SignInMethod, string> = {
  setup: 'owner setup',
  password: 'a password',
  magic: 'an email link',
  google: 'Google',
  pairing: 'a pairing code',
  dev: 'developer sign-in',
  invite: 'an invite',
};

const errText = (e: unknown) =>
  e instanceof ApiError ? e.message || 'That didn’t work. Try again in a moment.' : 'We couldn’t reach the server. Check your connection and try again.';

/** "just now", "5 minutes ago", "3 days ago", or a date. */
export function timeAgo(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** m:ss left until `at`, or null once it has passed. */
function clockLeft(at: number, now: number): string | null {
  const s = Math.ceil((at - now) / 1000);
  if (s <= 0) return null;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- password

function PasswordRow({ onOthersSignedOut }: { onOthersSignedOut: () => void }) {
  const auth = useStore(sessionStore, (s) => s.auth);
  const hasPassword = auth?.hasPassword ?? null;
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [others, setOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean; reauth?: boolean } | null>(null);
  const id = useId();

  useEffect(() => { if (hasPassword === null) void refreshAuth(); }, [hasPassword]);

  const close = () => { setOpen(false); setCurrent(''); setNext(''); setOthers(true); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (hasPassword && !current) { setMsg({ text: 'Enter your current password first.', error: true }); return; }
    if (next.length < PASSWORD_MIN_LENGTH) { setMsg({ text: `Use at least ${PASSWORD_MIN_LENGTH} characters.`, error: true }); return; }
    setBusy(true);
    setMsg(null);
    try {
      await authApi.setPassword({ password: next, signOutOthers: others, ...(hasPassword ? { currentPassword: current } : {}) });
      const a = sessionStore.get().auth;
      if (a) sessionStore.patch({ auth: { ...a, hasPassword: true } });
      close();
      setMsg({ text: others ? 'Password saved. Your other devices were signed out.' : 'Password saved.', error: false });
      if (others) onOthersSignedOut();
    } catch (err) {
      const code = errorCode(err);
      if (code === 'reauth_required') {
        setMsg({ text: 'For safety, a first password can only be set soon after signing in. Sign in again, then set a password.', error: true, reauth: true });
      } else if (code === 'wrong_password') {
        setMsg({ text: 'That isn’t your current password.', error: true });
      } else if (code === 'weak_password') {
        setMsg({ text: `Use at least ${PASSWORD_MIN_LENGTH} characters.`, error: true });
      } else {
        setMsg({ text: errText(err), error: true });
      }
    } finally {
      setBusy(false);
    }
  };


  return (
    <SetRow
      item={findItem(S, 'password')}
      label={hasPassword ? 'Password' : 'Set a password'}
      stacked
      hint={hasPassword
        ? 'You can sign in with your email and this password on any device.'
        : 'Optional. With a password you can sign in without waiting for an email.'}
    >
      {(ids) => (
        <div className="sd-block" aria-labelledby={ids.labelId}>
          {!open && (
            <div className="set-actions">
              <button type="button" className="set-btn" onClick={() => { setOpen(true); setMsg(null); }} data-testid="password-set-open">
                {hasPassword ? 'Change password' : 'Set a password'}
              </button>
            </div>
          )}
          {open && (
            <form className="set-own" onSubmit={save} noValidate data-testid="password-set-form">
              {hasPassword && (
                <label className="set-field" htmlFor={`${id}-cur`}>
                  <span>Current password</span>
                  <input
                    id={`${id}-cur`}
                    className="set-input"
                    type="password"
                    autoComplete="current-password"
                    value={current}
                    onChange={(e) => setCurrent(e.currentTarget.value)}
                    data-testid="password-set-current"
                  />
                </label>
              )}
              <label className="set-field" htmlFor={`${id}-new`}>
                <span>{hasPassword ? 'New password' : 'Password'} <span className="set-muted">(at least {PASSWORD_MIN_LENGTH} characters)</span></span>
                <input
                  id={`${id}-new`}
                  className="set-input"
                  type="password"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  value={next}
                  onChange={(e) => setNext(e.currentTarget.value)}
                  data-testid="password-set-new"
                />
              </label>
              <label className="sd-check">
                <input type="checkbox" checked={others} onChange={(e) => setOthers(e.currentTarget.checked)} data-testid="password-set-others" />
                <span>Sign out my other devices</span>
              </label>
              <div className="set-actions">
                <button type="submit" className="set-btn is-primary" disabled={busy} data-testid="password-set-submit">
                  {busy ? 'Saving…' : 'Save password'}
                </button>
                <button type="button" className="set-btn" onClick={() => { close(); setMsg(null); }} data-testid="password-set-cancel">Cancel</button>
              </div>
            </form>
          )}
          {msg && (
            <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'} data-testid="password-set-message">
              {msg.text}
              {msg.reauth && (
                <> <button type="button" className="set-link" onClick={() => void signOut()} data-testid="password-set-reauth">Sign out now</button></>
              )}
            </p>
          )}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- pairing code

function PairingRow() {
  const [code, setCode] = useState<PairingCodeResponse | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const left = code ? clockLeft(code.expiresAt, now) : null;
  const ticking = left !== null;
  useEffect(() => {
    if (!ticking) return undefined;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [ticking]);

  const make = async () => {
    setBusy(true);
    setErr(null);
    try {
      const c = await authApi.pairingCode();
      setNow(Date.now());
      setCode(c);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const expired = !!code && !left;
  const half = code ? Math.ceil(code.code.length / 2) : 0;

  return (
    <SetRow
      item={findItem(S, 'pairingCode')}
      label="Sign in another device"
      stacked
      hint="Get a short code here and type it on the other device. No email or password needed."
    >
      {() => (
        <div className="sd-block">
          {code && !expired && (
            <div className="sd-pair" aria-live="polite">
              <p className="sd-pair-code" data-testid="pair-code-display" aria-label={`Code ${code.code.split('').join(' ')}`}>
                <span>{code.code.slice(0, half)}</span>
                <span>{code.code.slice(half)}</span>
              </p>
              <p className="sd-pair-left" data-testid="pair-code-countdown">Works for {left}</p>
              <p className="set-muted sd-pair-hint">
                Open {APP_NAME} on the other device, choose “Use a code from another device”, and type this code. It works once.
              </p>
            </div>
          )}
          {expired && <p className="set-muted" data-testid="pair-code-countdown">That code expired.</p>}
          <div className="set-actions">
            <button type="button" className={code ? 'set-btn' : 'set-btn is-primary'} disabled={busy} onClick={() => void make()} data-testid="pair-create">
              {busy ? 'Making a code…' : code ? 'Make a new code' : 'Show a code'}
            </button>
            {code && !expired && (
              <button type="button" className="set-btn" onClick={() => setCode(null)} data-testid="pair-hide">Done</button>
            )}
          </div>
          {err && <p className="set-error" role="alert">{err}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- devices

function DeviceItem(props: {
  device: Device;
  onRenamed: (d: Device) => void;
  onRevoke: (d: Device) => Promise<void>;
}) {
  const d = props.device;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(d.name);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => { if (editing) input.current?.select(); }, [editing]);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const v = name.trim();
    if (!v) { setErr('Give it a name.'); return; }
    if (v === d.name) { setEditing(false); return; }
    setBusy(true);
    setErr(null);
    try {
      const { device } = await authApi.renameDevice(d.id, { name: v.slice(0, DEVICE_NAME_MAX) });
      props.onRenamed(device);
      setEditing(false);
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); setName(d.name); setErr(null); }
  };

  const revoke = async () => {
    setBusy(true);
    setErr(null);
    try {
      await props.onRevoke(d);
    } catch (e2) {
      setErr(errText(e2));
      setBusy(false);
    }
  };

  return (
    <li className="sd-device" data-testid="device-row" data-current={d.current ? 'true' : undefined} aria-labelledby={`${id}-name`}>
      <div className="sd-device-main">
        {editing ? (
          <form className="set-inline-form" onSubmit={save}>
            <label className="set-sr" htmlFor={`${id}-input`}>Device name</label>
            <input
              ref={input}
              id={`${id}-input`}
              className="set-input"
              value={name}
              maxLength={DEVICE_NAME_MAX}
              onChange={(e) => setName(e.currentTarget.value)}
              onKeyDown={onKey}
              data-testid="device-name-input"
            />
            <button type="submit" className="set-btn" disabled={busy} data-testid="device-rename-save">Save</button>
            <button type="button" className="set-link" onClick={() => { setEditing(false); setName(d.name); setErr(null); }}>Cancel</button>
          </form>
        ) : (
          <p className="sd-device-name" id={`${id}-name`}>
            <span>{d.name}</span>
            {d.current && <span className="set-tag" data-testid="device-current">This device</span>}
          </p>
        )}
        <p className="sd-device-meta">
          {d.method ? <>Signed in with {METHOD_LABEL[d.method] ?? d.method} · </> : null}
          {d.current ? 'Active now' : <>Last active {timeAgo(d.lastSeenAt)}</>}
        </p>
        {err && <p className="set-error" role="alert">{err}</p>}
      </div>
      {!editing && (
        <div className="sd-device-tools">
          <button type="button" className="set-link" onClick={() => { setName(d.name); setEditing(true); }} data-testid="device-rename" aria-label={`Rename ${d.name}`}>
            Rename
          </button>
          <button type="button" className="set-btn" disabled={busy} onClick={() => void revoke()} data-testid="device-revoke" aria-label={`Sign out ${d.name}`}>
            Sign out
          </button>
        </div>
      )}
    </li>
  );
}

function DevicesRow(props: {
  devices: Device[] | null;
  loadError: string | null;
  reload: () => void;
  setDevices: (fn: (ds: Device[]) => Device[]) => void;
}) {
  const { devices } = props;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const others = devices?.filter((d) => !d.current).length ?? 0;

  const revoke = async (d: Device) => {
    await authApi.revokeDevice(d.id);
    if (d.current) {
      markSignedOut();
      navigate(PAGES.signin, { replace: true });
      return;
    }
    props.setDevices((ds) => ds.filter((x) => x.id !== d.id));
    setMsg({ text: `Signed out ${d.name}.`, error: false });
  };

  const revokeOthers = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const { revoked } = await authApi.revokeOthers();
      props.setDevices((ds) => ds.filter((x) => x.current));
      setMsg({ text: revoked === 1 ? 'Signed out of 1 other device.' : `Signed out of ${revoked} other devices.`, error: false });
    } catch (e) {
      setMsg({ text: errText(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetRow item={findItem(S, 'devices')} stacked hint="Each browser or app where you’re signed in. Signing one out ends its session at once.">
      {() => (
        <div className="sd-block">
          {props.loadError ? (
            <p className="set-error" role="alert">
              {props.loadError} <button type="button" className="set-link" onClick={props.reload}>Try again</button>
            </p>
          ) : !devices ? (
            <p className="set-muted">Loading…</p>
          ) : (
            <>
              <ul className="sd-list" aria-label="Signed-in devices">
                {devices.map((d) => (
                  <DeviceItem
                    key={d.id}
                    device={d}
                    onRenamed={(nd) => props.setDevices((ds) => ds.map((x) => (x.id === nd.id ? { ...x, ...nd } : x)))}
                    onRevoke={revoke}
                  />
                ))}
              </ul>
              {others > 0 && (
                <div className="set-actions">
                  <button type="button" className="set-btn is-danger" disabled={busy} onClick={() => void revokeOthers()} data-testid="devices-revoke-others">
                    Sign out everywhere else
                  </button>
                </div>
              )}
            </>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}

// ---------------------------------------------------------------- section

export function DevicesSection() {
  const [devices, setDevicesState] = useState<Device[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(() => {
    setLoadError(null);
    authApi.devices().then(
      ({ devices: ds }) => setDevicesState(ds),
      (e: unknown) => setLoadError(e instanceof ApiError ? 'Your devices didn’t load.' : 'We couldn’t reach the server to list your devices.'),
    );
  }, []);
  useEffect(reload, [reload]);

  const setDevices = useCallback((fn: (ds: Device[]) => Device[]) => setDevicesState((ds) => (ds ? fn(ds) : ds)), []);

  return (
    <>
      <PasswordRow onOthersSignedOut={reload} />
      <PairingRow />
      <DevicesRow devices={devices} loadError={loadError} reload={reload} setDevices={setDevices} />
    </>
  );
}
