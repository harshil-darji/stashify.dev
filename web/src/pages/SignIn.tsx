// OWNER: S02 auth. Sign-in page: Google button only when providers.google, magic-link email
// form when providers.magicLink (shows "check your email"; in dev shows the link), and a
// dev-login form when providers.dev (data-testid="dev-login-email" / "dev-login-submit").
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { APP_NAME, APP_TAGLINE } from '../../../shared/brand';
import { ROUTES, PAGES } from '../../../shared/api';
import { api, ApiError } from '../lib/api';
import { useStore } from '../lib/store';
import { navigate } from '../lib/router';
import { sessionStore } from '../state/session';
import './signin.css';

const ERRORS: Record<string, string> = {
  link: 'That sign-in link has expired or was already used. Ask for a fresh one below.',
  google: "Signing in with Google didn't go through. Try again, or use an email link.",
};

/** Where to land after signing in: the page they were on, unless that page is /signin itself. */
function currentTarget(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const { pathname, search } = window.location;
  if (pathname === PAGES.signin || pathname === '/') return undefined;
  return pathname + search;
}

function messageOf(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return 'Too many attempts. Give it a few minutes and try again.';
    if (e.status === 400) return 'That email address doesn’t look right.';
    return e.message || 'Something went wrong. Try again in a moment.';
  }
  return "We couldn't reach the server. Check your connection and try again.";
}

export function SignIn({ error }: { error?: string }) {
  const providers = useStore(sessionStore, (s) => s.providers);
  const signedInAs = useStore(sessionStore, (s) => (s.status === 'signedIn' ? s.user?.email ?? null : null));
  const target = currentTarget();

  const [email, setEmail] = useState('');
  const [phase, setPhase] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [sentTo, setSentTo] = useState('');
  const [devLink, setDevLink] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const sentHeading = useRef<HTMLHeadingElement>(null);
  const emailId = useId();
  const errId = useId();

  useEffect(() => {
    if (phase === 'sent') sentHeading.current?.focus();
  }, [phase]);

  async function sendLink(to: string) {
    setPhase('sending');
    setFormError(null);
    try {
      const res = await api.magicRequest({ email: to, ...(target ? { redirectTo: target } : {}) });
      setSentTo(to);
      setDevLink(res.devLink ?? null);
      setPhase('sent');
    } catch (e) {
      setFormError(messageOf(e));
      setPhase(sentTo ? 'sent' : 'idle');
    }
  }

  function onMagicSubmit(e: FormEvent) {
    e.preventDefault();
    const v = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
      setFormError('Enter the email address you want to sign in with.');
      return;
    }
    void sendLink(v);
  }

  const googleHref = `${ROUTES.auth.googleStart}${target ? `?redirectTo=${encodeURIComponent(target)}` : ''}`;
  const noProviders = !providers.google && !providers.magicLink && !providers.dev;
  // While re-sending from the "check your email" panel, keep that panel up (no flicker).
  const showSent = phase === 'sent' || (phase === 'sending' && !!sentTo);
  const banner = error ? ERRORS[error] ?? 'Something went wrong while signing in. Try again.' : null;

  return (
    <main className="signin" aria-labelledby="signin-title">
      <div className="signin-sheet">
        <header className="signin-head">
          <h1 id="signin-title" className="signin-wordmark">
            {APP_NAME}
            <span className="signin-dot" aria-hidden="true" />
          </h1>
          <p className="signin-tagline">{APP_TAGLINE}</p>
        </header>

        {banner && (
          <p className="signin-banner" role="alert" data-testid="signin-error">{banner}</p>
        )}

        {signedInAs && (
          <p className="signin-note">
            You’re signed in as {signedInAs}. <a href={PAGES.home} onClick={(e) => { e.preventDefault(); navigate(PAGES.home); }}>Back to your notes</a>
          </p>
        )}

        {noProviders && (
          <p className="signin-note" data-testid="signin-unavailable">
            Sign-in isn’t set up on this server yet. Whoever runs it can turn on email links or Google.
          </p>
        )}

        {providers.google && (
          <a className="signin-google" href={googleHref} data-testid="google-signin">
            <GoogleMark />
            <span>Continue with Google</span>
          </a>
        )}

        {providers.google && providers.magicLink && (
          <div className="signin-or" role="separator" aria-label="or"><span aria-hidden="true">or</span></div>
        )}

        {providers.magicLink && (
          <section className="signin-magic" aria-live="polite">
            {showSent ? (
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
                {formError && <p className="signin-field-error" role="alert">{formError}</p>}
                <div className="signin-row">
                  <button type="button" className="signin-quiet" onClick={() => { setPhase('idle'); setSentTo(''); setDevLink(null); setFormError(null); }}>
                    Use a different email
                  </button>
                  <button type="button" className="signin-quiet" disabled={phase === 'sending'} onClick={() => void sendLink(sentTo)}>
                    {phase === 'sending' ? 'Sending…' : 'Send it again'}
                  </button>
                </div>
              </div>
            ) : (
              <form className="signin-form" onSubmit={onMagicSubmit} noValidate>
                <label className="signin-label" htmlFor={emailId}>Email</label>
                <input
                  id={emailId}
                  className="signin-input"
                  type="email"
                  name="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus={!providers.google}
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={formError ? true : undefined}
                  aria-describedby={formError ? errId : undefined}
                  data-testid="magic-email"
                  required
                />
                {formError && <p id={errId} className="signin-field-error" role="alert">{formError}</p>}
                <button type="submit" className="signin-primary" disabled={phase === 'sending'} data-testid="magic-submit">
                  {phase === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
                </button>
              </form>
            )}
          </section>
        )}

        {providers.dev && <DevLogin target={target} />}
      </div>
    </main>
  );
}

function DevLogin({ target }: { target?: string }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useId();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const v = email.trim();
    if (!v.includes('@')) { setErr('Enter an email address.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const { user } = await api.devLogin({ email: v });
      sessionStore.patch({ status: 'signedIn', user });
      navigate(target ?? PAGES.home, { replace: true });
    } catch (e2) {
      setErr(messageOf(e2));
      setBusy(false);
    }
  }

  return (
    <form className="signin-dev" onSubmit={onSubmit} aria-label="Developer sign-in" noValidate>
      <p className="signin-dev-title">Developer sign-in <span className="signin-hint">(no email, local only)</span></p>
      <div className="signin-row">
        <label className="signin-visually-hidden" htmlFor={id}>Developer email</label>
        <input
          id={id}
          className="signin-input signin-input-small"
          type="email"
          autoComplete="off"
          placeholder="dev@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="dev-login-email"
        />
        <button type="submit" className="signin-quiet" disabled={busy} data-testid="dev-login-submit">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </div>
      {err && <p className="signin-field-error" role="alert">{err}</p>}
    </form>
  );
}

/**
 * Sign out everywhere in this tab: ends the server session, clears the app session state and
 * goes to the sign-in page. Safe to call when the network is down (the local state still clears).
 * For the account menu (S15) and Settings > Profile (S14).
 */
export async function signOut(): Promise<void> {
  try { await api.signout(); } catch { /* the cookie may already be gone; sign out locally anyway */ }
  sessionStore.patch({ status: 'signedOut', user: null });
  navigate(PAGES.signin, { replace: true });
}

/** Google's "G" mark, as their sign-in branding guidelines ask for. */
function GoogleMark() {
  return (
    <svg className="signin-google-mark" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72A5.41 5.41 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 9 0 9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}
