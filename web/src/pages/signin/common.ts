// OWNER: Slice D. Helpers shared by the sign-in forms: error copy, where to land, finishing.
import { PAGES } from '../../../../shared/api';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../../shared/auth';
import type { User } from '../../../../shared/types';
import { ApiError } from '../../lib/api';
import { lockedMinutes } from '../../lib/authApi';
import { navigate } from '../../lib/router';
import { refreshAuth } from '../../state/boot';
import { sessionStore } from '../../state/session';

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Where to land after signing in: the page they were on, unless that page is /signin itself. */
export function currentTarget(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const { pathname, search } = window.location;
  if (pathname === PAGES.signin || pathname === '/') return undefined;
  return pathname + search;
}

/** A query parameter of the sign-in page (?invite=, ?pair=). */
export function pageParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

/** Client-side password check; null when it is fine. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (pw.length > PASSWORD_MAX_LENGTH) return `Keep it under ${PASSWORD_MAX_LENGTH} characters.`;
  return null;
}

const CODE_TEXT: Record<string, string> = {
  bad_credentials: 'That email and password don’t match. Check both and try again.',
  signups_closed: 'This notebook is invite-only. Ask its owner for an invite link.',
  invite_invalid: 'That invite link has expired or was already used. Ask whoever sent it for a new one.',
  account_exists: 'There’s already an account with that email. Sign in instead.',
  weak_password: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  bad_code: 'That code didn’t work. Codes last 10 minutes and work once, so make a new one and try again.',
  already_set_up: 'This notebook already has an owner. Sign in below.',
  setup_token: 'That setup code isn’t right. It’s the OWNER_SETUP_TOKEN value on the server.',
  bad_origin: 'This page and the server disagree about where you are. Open the notebook from its usual address.',
};

/** Calm copy for anything a sign-in request can throw. */
export function signInError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'locked') {
      const n = lockedMinutes(e);
      return `Too many tries. Try again in ${n} minute${n === 1 ? '' : 's'}.`;
    }
    if (CODE_TEXT[e.code]) return CODE_TEXT[e.code];
    if (e.status === 429) return 'Too many attempts. Give it a few minutes and try again.';
    if (e.status === 400) return 'That email address doesn’t look right.';
    return e.message || 'Something went wrong. Try again in a moment.';
  }
  return "We couldn't reach the server. Check your connection and try again.";
}

/** Signed in inside the page: flip the session, go where they were headed, refresh role facts. */
export function finishSignIn(user: User, target?: string): void {
  sessionStore.patch({ status: 'signedIn', user });
  navigate(target ?? PAGES.home, { replace: true });
  void refreshAuth();
}
