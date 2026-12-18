// OWNER: S02 auth; sign-in methods reworked by Slice D. The sign-in page:
// - owner setup on a fresh install (auth.needsSetup),
// - password sign-in and, when sign-ups are open or an invite is present, account creation,
// - the emailed link (providers.magicLink), Google (providers.google, carrying any invite),
// - a pairing code from another device (?pair=1 or "Use a code from another device"),
// - the dev-login form when providers.dev (data-testid="dev-login-email" / "dev-login-submit").
import { useId, useState, type FormEvent } from 'react';
import { APP_NAME, APP_TAGLINE } from '../../../shared/brand';
import { PAGES } from '../../../shared/api';
import { api } from '../lib/api';
import { googleStartHref } from '../lib/authApi';
import { useStore } from '../lib/store';
import { navigate } from '../lib/router';
import { sessionStore } from '../state/session';
import { refreshAuth } from '../state/boot';
import { OwnerSetup } from './signin/OwnerSetup';
import { PasswordForm, type FormMode } from './signin/PasswordForm';
import { PairForm } from './signin/PairForm';
import { InviteForm, useInvite } from './signin/InviteForm';
import { currentTarget, finishSignIn, pageParam, signInError } from './signin/common';
import './signin.css';

const ERRORS: Record<string, string> = {
  link: 'That sign-in link has expired or was already used. Ask for a fresh one below.',
  google: "Signing in with Google didn't go through. Try again, or use an email link.",
  closed: 'This notebook is invite-only. Ask its owner for an invite link.',
};

/** Drop one query parameter from the address bar without a navigation. */
function dropParam(name: string): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(name)) return;
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

export function SignIn({ error }: { error?: string }) {
  const providers = useStore(sessionStore, (s) => s.providers);
  const auth = useStore(sessionStore, (s) => s.auth);
  const signedInAs = useStore(sessionStore, (s) => (s.status === 'signedIn' ? s.user?.email ?? null : null));
  const target = currentTarget();

  const [inviteToken] = useState(() => pageParam('invite'));
  const invite = useInvite(inviteToken);
  const inviteValid = invite.state === 'valid';
  const [pairing, setPairing] = useState(() => pageParam('pair') === '1');
  // Unset until they toggle: a valid invite opens on "create account".
  const [chosenMode, setMode] = useState<FormMode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const setup = auth?.needsSetup === true;
  const passwordOn = !!auth?.password && !setup;
  const pairOn = !!auth?.pairing && !setup;
  const canSignUp = passwordOn && (auth?.signups === 'open' || inviteValid);
  const mode: FormMode = chosenMode ?? (inviteValid ? 'signup' : 'signin');
  const carriedInvite = inviteValid ? inviteToken : null;
  const lockedEmail = inviteValid ? invite.info.email : null;

  const noProviders = !providers.google && !providers.magicLink && !providers.dev && !passwordOn && !setup;
  const banner = error ? ERRORS[error] ?? 'Something went wrong while signing in. Try again.' : null;
  const otherMethods = providers.google || providers.magicLink;

  function leavePairing() {
    setPairing(false);
    dropParam('pair');
  }

  const methods = (
    <>
      {providers.google && (
        <a className="signin-google" href={googleStartHref(target, carriedInvite)} data-testid="google-signin">
          <GoogleMark />
          <span>Continue with Google</span>
        </a>
      )}

      {providers.google && (providers.magicLink || passwordOn) && (
        <div className="signin-or" role="separator" aria-label="or"><span aria-hidden="true">or</span></div>
      )}

      <PasswordForm
        providers={providers}
        passwordOn={passwordOn}
        mode={canSignUp ? mode : 'signin'}
        invite={carriedInvite}
        lockedEmail={lockedEmail}
        target={target}
        autoFocus={!providers.google}
      />
    </>
  );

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
        {notice && <p className="signin-banner" data-testid="signin-notice">{notice}</p>}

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

        {setup ? (
          <>
            <OwnerSetup
              needsToken={!!auth?.setupNeedsToken}
              passwordOptional={auth?.passwordOptional === true}
              target={target}
              onTaken={() => { setNotice(`This ${APP_NAME} already has an owner. Sign in below.`); void refreshAuth(); }}
            />
            {otherMethods && (
              <div className="signin-or" role="separator" aria-label="or other ways to sign in">
                <span aria-hidden="true">or</span>
              </div>
            )}
            {otherMethods && methods}
          </>
        ) : pairing && pairOn ? (
          <PairForm onBack={leavePairing} target={target} />
        ) : (
          <>
            <InviteForm check={invite} />
            {methods}
            {(canSignUp || pairOn) && (
              <div className="signin-links">
                {canSignUp && (
                  <button
                    type="button"
                    className="signin-quiet"
                    onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
                    data-testid="signup-toggle"
                  >
                    {mode === 'signin' ? 'New here? Create an account' : 'Have an account? Sign in'}
                  </button>
                )}
                {pairOn && (
                  <button type="button" className="signin-quiet" onClick={() => setPairing(true)} data-testid="pair-link">
                    Use a code from another device
                  </button>
                )}
              </div>
            )}
          </>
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
      finishSignIn(user, target);
    } catch (e2) {
      setErr(signInError(e2));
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
