// OWNER: Slice D. Sign in with a short code made on a device that is already signed in.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { PAIRING_CODE_LENGTH } from '../../../../shared/auth';
import { authApi } from '../../lib/authApi';
import { finishSignIn, signInError } from './common';

export function PairForm(props: { onBack: () => void; target?: string }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => { input.current?.focus(); }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (code.length !== PAIRING_CODE_LENGTH) {
      setErr(`Enter all ${PAIRING_CODE_LENGTH} digits.`);
      input.current?.focus();
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const { user } = await authApi.pairRedeem({ code });
      finishSignIn(user, props.target);
    } catch (e2) {
      setBusy(false);
      setErr(signInError(e2));
      input.current?.select();
    }
  }

  return (
    <section className="signin-card" data-testid="pair-form" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="signin-card-title">Sign in with a code</h2>
      <p className="signin-card-body">
        On a device where you’re already signed in, open Settings, then Sign-in &amp; devices, and choose
        “Sign in another device”. Type the code it shows.
      </p>
      <form className="signin-form" onSubmit={onSubmit} noValidate>
        <label className="signin-label" htmlFor={`${id}-code`}>Code</label>
        <input
          ref={input}
          id={`${id}-code`}
          className="signin-input signin-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern={`[0-9]{${PAIRING_CODE_LENGTH}}`}
          maxLength={PAIRING_CODE_LENGTH}
          spellCheck={false}
          placeholder={'0'.repeat(PAIRING_CODE_LENGTH)}
          value={code}
          onChange={(e) => { setCode(e.target.value.replace(/\D+/g, '').slice(0, PAIRING_CODE_LENGTH)); setErr(null); }}
          aria-invalid={err ? true : undefined}
          aria-describedby={err ? `${id}-err` : undefined}
          data-testid="pair-code"
        />
        {err && <p id={`${id}-err`} className="signin-field-error" role="alert">{err}</p>}
        <button type="submit" className="signin-primary" disabled={busy} data-testid="pair-submit">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <div className="signin-row">
        <button type="button" className="signin-quiet" onClick={props.onBack} data-testid="pair-back">
          Back to other ways to sign in
        </button>
      </div>
    </section>
  );
}
