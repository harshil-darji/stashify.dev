// OWNER: Slice D. First visit on a fresh install: create the owner account.
import { useId, useState, type FormEvent } from 'react';
import { APP_NAME } from '../../../../shared/brand';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../../shared/auth';
import { authApi, errorCode } from '../../lib/authApi';
import { EMAIL_RE, finishSignIn, passwordProblem, signInError } from './common';

type Field = 'name' | 'email' | 'password' | 'token';

export function OwnerSetup(props: {
  needsToken: boolean;
  /** The server lets this computer skip the password (it would sign in automatically). */
  passwordOptional?: boolean;
  target?: string;
  onTaken: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field: Field | null; text: string } | null>(null);
  const id = useId();
  const errId = `${id}-err`;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const em = email.trim();
    if (!EMAIL_RE.test(em)) { setErr({ field: 'email', text: 'Enter the email address you’ll sign in with.' }); return; }
    const skipPassword = !!props.passwordOptional && password === '';
    const pwProblem = skipPassword ? null : passwordProblem(password);
    if (pwProblem) { setErr({ field: 'password', text: pwProblem }); return; }
    if (props.needsToken && !token.trim()) { setErr({ field: 'token', text: 'Enter the setup code from the server’s settings.' }); return; }
    setBusy(true);
    setErr(null);
    try {
      const { user } = await authApi.setup({
        email: em,
        ...(skipPassword ? {} : { password }),
        displayName: name.trim() || null,
        ...(props.needsToken ? { setupToken: token.trim() } : {}),
      });
      finishSignIn(user, props.target);
    } catch (e2) {
      setBusy(false);
      if (errorCode(e2) === 'already_set_up') { props.onTaken(); return; }
      const code = errorCode(e2);
      setErr({ field: code === 'setup_token' ? 'token' : code === 'weak_password' ? 'password' : null, text: signInError(e2) });
    }
  }

  const invalid = (f: Field) => (err?.field === f ? { 'aria-invalid': true as const, 'aria-describedby': errId } : {});

  return (
    <section className="signin-card" data-testid="owner-setup" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="signin-card-title">Set up {APP_NAME}</h2>
      <p className="signin-card-body">
        You’re the first one here. This account owns the notebook and decides who else can sign in.
      </p>
      <form className="signin-form" onSubmit={onSubmit} noValidate>
        <label className="signin-label" htmlFor={`${id}-name`}>Your name</label>
        <input
          id={`${id}-name`}
          className="signin-input"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          data-testid="setup-name"
        />
        <label className="signin-label" htmlFor={`${id}-email`}>Email address</label>
        <input
          id={`${id}-email`}
          className="signin-input"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="setup-email"
          required
          {...invalid('email')}
        />
        <label className="signin-label" htmlFor={`${id}-pw`}>
          Choose a password{props.passwordOptional && <span className="signin-optional"> (optional)</span>}
        </label>
        <input
          id={`${id}-pw`}
          className="signin-input"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          data-testid="setup-password"
          required={!props.passwordOptional}
          aria-describedby={err?.field === 'password' ? errId : `${id}-pw-hint`}
          {...invalid('password')}
        />
        <span className="signin-hint" id={`${id}-pw-hint`} data-testid="setup-password-hint">
          {props.passwordOptional
            ? <>Optional. Without one, this computer and your home network sign you in automatically.</>
            : <>At least {PASSWORD_MIN_LENGTH} characters. A short sentence works well.</>}
        </span>
        {props.needsToken && (
          <>
            <label className="signin-label" htmlFor={`${id}-token`}>Setup code</label>
            <input
              id={`${id}-token`}
              className="signin-input"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              data-testid="setup-token"
              required
              {...invalid('token')}
            />
            <span className="signin-hint">Whoever runs the server set it as OWNER_SETUP_TOKEN.</span>
          </>
        )}
        {err && <p id={errId} className="signin-field-error" role="alert">{err.text}</p>}
        <button type="submit" className="signin-primary" disabled={busy} data-testid="setup-submit">
          {busy ? 'Setting up…' : `Create the owner account`}
        </button>
      </form>
    </section>
  );
}
