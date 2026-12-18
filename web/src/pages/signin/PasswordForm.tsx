// OWNER: Slice D. The everyday sign-in form: one email field shared by password sign-in,
// account creation and the emailed link, plus the "check your email" state.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { AuthProviders } from '../../../../shared/api';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../../shared/auth';
import { authApi } from '../../lib/authApi';
import { EMAIL_RE, finishSignIn, passwordProblem, signInError } from './common';

export type FormMode = 'signin' | 'signup';
type Field = 'email' | 'password' | 'name' | null;

export function PasswordForm(props: {
  providers: AuthProviders;
  /** Password sign-in exists on this server (AuthState.password). */
  passwordOn: boolean;
  mode: FormMode;
  invite: string | null;
  /** The invite is bound to this address: prefilled and read-only while creating an account. */
  lockedEmail: string | null;
  target?: string;
  autoFocus: boolean;
}) {
  const { providers, passwordOn, mode, invite, target } = props;
  const signup = passwordOn && mode === 'signup';
  const locked = signup ? props.lockedEmail : null;

  const [email, setEmail] = useState(locked ?? '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [phase, setPhase] = useState<'idle' | 'sending' | 'sent' | 'signing'>('idle');
  const [sentTo, setSentTo] = useState('');
  const [devLink, setDevLink] = useState<string | null>(null);
  const [formError, setFormError] = useState<{ field: Field; text: string } | null>(null);
  const sentHeading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const emailId = `${id}-email`;
  const errId = `${id}-err`;

  useEffect(() => { if (locked) setEmail(locked); }, [locked]);
  useEffect(() => { setFormError(null); }, [mode]);
  useEffect(() => {
    if (phase === 'sent') sentHeading.current?.focus();
  }, [phase]);

  const fail = (field: Field, text: string) => setFormError({ field, text });

  async function sendLink(to: string) {
    setPhase('sending');
    setFormError(null);
    try {
      const res = await authApi.magicRequest({ email: to, ...(target ? { redirectTo: target } : {}), ...(invite ? { invite } : {}) });
      setSentTo(to);
      setDevLink(res.devLink ?? null);
      setPhase('sent');
    } catch (e) {
      fail(null, signInError(e));
      setPhase(sentTo ? 'sent' : 'idle');
    }
  }

  function checkedEmail(): string | null {
    const v = (locked ?? email).trim();
    if (!EMAIL_RE.test(v)) {
      fail('email', signup ? 'Enter the email address you want to use.' : 'Enter the email address you want to sign in with.');
      return null;
    }
    return v;
  }

  function onMagic() {
    const v = checkedEmail();
    if (v) void sendLink(v);
  }

  async function onPassword() {
    const v = checkedEmail();
    if (!v) return;
    if (signup) {
      const problem = passwordProblem(password);
      if (problem) { fail('password', problem); return; }
    } else if (!password) {
      fail('password', providers.magicLink ? 'Enter your password, or have a sign-in link emailed to you.' : 'Enter your password.');
      return;
    }
    setPhase('signing');
    setFormError(null);
    try {
      const { user } = signup
        ? await authApi.passwordSignUp({ email: v, password, displayName: name.trim() || null, ...(invite ? { invite } : {}) })
        : await authApi.passwordSignIn({ email: v, password });
      finishSignIn(user, target);
    } catch (e) {
      setPhase('idle');
      fail(null, signInError(e));
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (passwordOn) void onPassword();
    else onMagic();
  }

  // While re-sending from the "check your email" panel, keep that panel up (no flicker).
  const showSent = phase === 'sent' || (phase === 'sending' && !!sentTo);
  const busy = phase === 'sending' || phase === 'signing';
  const invalid = (f: Field) =>
    formError && (formError.field === f || (f === 'email' && formError.field === null && !passwordOn))
      ? { 'aria-invalid': true as const, 'aria-describedby': errId }
      : {};

  if (!passwordOn && !providers.magicLink) return null;

  if (showSent) {
    return (
      <section className="signin-magic" aria-live="polite">
        <div className="signin-sent" data-testid="magic-sent">
          <h2 ref={sentHeading} tabIndex={-1} className="signin-sent-title">Check your email</h2>
          <p className="signin-sent-body">
            We sent a sign-in link to <strong>{sentTo}</strong>. It works once, for the next 15 minutes.
          </p>
          {devLink && (
            <p className="signin-devlink">
              <a href={devLink} data-testid="magic-dev-link">Open the sign-in link</a>
              <span className="signin-hint">Shown here because this server runs in development mode.</span>
            </p>
          )}
          {formError && <p className="signin-field-error" role="alert">{formError.text}</p>}
          <div className="signin-row">
            <button type="button" className="signin-quiet" onClick={() => { setPhase('idle'); setSentTo(''); setDevLink(null); setFormError(null); }}>
              Use a different email
            </button>
            <button type="button" className="signin-quiet" disabled={phase === 'sending'} onClick={() => void sendLink(sentTo)}>
              {phase === 'sending' ? 'Sending…' : 'Send it again'}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="signin-magic" aria-live="polite">
      <form className="signin-form" onSubmit={onSubmit} noValidate data-mode={signup ? 'signup' : 'signin'}>
        {signup && (
          <>
            <label className="signin-label" htmlFor={`${id}-name`}>Your name</label>
            <input
              id={`${id}-name`}
              className="signin-input"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="signup-name"
            />
          </>
        )}
        <label className="signin-label" htmlFor={emailId}>Email</label>
        <input
          id={emailId}
          className="signin-input"
          type="email"
          name="email"
          inputMode="email"
          autoComplete={signup ? 'email' : 'username'}
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={props.autoFocus && !locked}
          placeholder="you@example.com"
          value={locked ?? email}
          readOnly={!!locked}
          aria-readonly={locked ? true : undefined}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="magic-email"
          required
          {...invalid('email')}
        />
        {locked && <span className="signin-hint" data-testid="invite-email-locked">This invite is for this address.</span>}
        {passwordOn && (
          <>
            <label className="signin-label" htmlFor={`${id}-pw`}>{signup ? 'Choose a password' : 'Password'}</label>
            <input
              id={`${id}-pw`}
              className="signin-input"
              type="password"
              name="password"
              autoComplete={signup ? 'new-password' : 'current-password'}
              maxLength={PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="password-input"
              {...invalid('password')}
            />
            {signup && <span className="signin-hint">At least {PASSWORD_MIN_LENGTH} characters.</span>}
          </>
        )}
        {formError && <p id={errId} className="signin-field-error" role="alert">{formError.text}</p>}
        {passwordOn && (
          <button type="submit" className="signin-primary" disabled={busy} data-testid={signup ? 'signup-submit' : 'password-submit'}>
            {phase === 'signing' ? (signup ? 'Creating your account…' : 'Signing in…') : signup ? 'Create account' : 'Sign in'}
          </button>
        )}
        {providers.magicLink && (
          <button
            type={passwordOn ? 'button' : 'submit'}
            className={passwordOn ? 'signin-secondary' : 'signin-primary'}
            disabled={busy}
            onClick={passwordOn ? onMagic : undefined}
            data-testid="magic-submit"
          >
            {phase === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
          </button>
        )}
      </form>
    </section>
  );
}
