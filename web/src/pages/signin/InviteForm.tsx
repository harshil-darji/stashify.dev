// OWNER: Slice D. An invite link (/signin?invite=…): check it, then say who it's for.
import { useEffect, useState } from 'react';
import { APP_NAME } from '../../../../shared/brand';
import type { InviteInfo } from '../../../../shared/auth';
import { authApi } from '../../lib/authApi';

export type InviteCheck =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'valid'; info: InviteInfo }
  | { state: 'invalid' }
  | { state: 'unreachable' };

/** Looks the invite token up once. No token: state 'none' and no request. */
export function useInvite(token: string | null): InviteCheck {
  const [check, setCheck] = useState<InviteCheck>(token ? { state: 'loading' } : { state: 'none' });
  useEffect(() => {
    if (!token) { setCheck({ state: 'none' }); return; }
    let live = true;
    setCheck({ state: 'loading' });
    authApi.invite(token).then(
      (info) => { if (live) setCheck(info.valid ? { state: 'valid', info } : { state: 'invalid' }); },
      (e: unknown) => {
        if (!live) return;
        // A refused lookup reads the same as a bad invite; only a dead network is different.
        setCheck(e instanceof TypeError ? { state: 'unreachable' } : { state: 'invalid' });
      },
    );
    return () => { live = false; };
  }, [token]);
  return check;
}

export function InviteForm({ check }: { check: InviteCheck }) {
  if (check.state === 'none') return null;
  if (check.state === 'loading') {
    return <p className="signin-note" data-testid="invite-loading">Checking your invite…</p>;
  }
  if (check.state === 'unreachable') {
    return (
      <p className="signin-banner" data-testid="invite-invalid">
        We couldn’t check this invite. Check your connection and reload the page.
      </p>
    );
  }
  if (check.state === 'invalid') {
    return (
      <p className="signin-banner" data-testid="invite-invalid">
        This invite link has expired or was already used. Ask whoever sent it for a new one. If you already
        have an account, sign in below.
      </p>
    );
  }
  const { email } = check.info;
  return (
    <section className="signin-invite" data-testid="invite-valid">
      <h2 className="signin-card-title">You’ve been invited to {APP_NAME}</h2>
      <p className="signin-card-body">
        {email ? <>Create your account with <strong>{email}</strong> below.</> : 'Create your account below.'}
      </p>
    </section>
  );
}
