// OWNER: S19 app-shell. Loading the signed-in session: who, prefs, onboarding, AI status.
// Prefs and the user are cached on this device so a reload paints in the right theme at once,
// and so a server that is briefly unreachable doesn't bounce a writer to the sign-in page.
import { api, ApiError, setUnauthorizedHandler } from '../lib/api';
import { STORAGE_PREFIX } from '../../../shared/brand';
import { DEFAULT_PREFS, type Prefs, type User } from '../../../shared/types';
import type { AuthProviders } from '../../../shared/api';
import { sessionStore } from './session';
import { applyPrefs } from '../settings/applyPrefs';

const PREFS_KEY = `${STORAGE_PREFIX}:prefs`;
const USER_KEY = `${STORAGE_PREFIX}:user`;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function writeJson(key: string, v: unknown): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable: fine */
  }
}

export function cachedPrefs(): Prefs {
  return { ...DEFAULT_PREFS, ...(readJson<Partial<Prefs>>(PREFS_KEY) ?? {}) };
}

/** Theme, text size and ink as early as possible (before the network answers). */
export function applyEarlyPrefs(): void {
  const prefs = cachedPrefs();
  sessionStore.patch({ prefs });
  safeApply(prefs);
}

export function safeApply(prefs: Prefs): void {
  const root = document.documentElement;
  // Baseline attributes the tokens understand, in case applyPrefs sets only CSS variables.
  if (prefs.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', prefs.theme);
  root.setAttribute('data-text-size', prefs.textSize);
  root.setAttribute('data-ink', prefs.inkColor);
  root.setAttribute('data-ai-lettering', prefs.aiLettering);
  try {
    applyPrefs(prefs);
  } catch (e) {
    console.warn('applyPrefs failed', e);
  }
}

let lastPrefs: Prefs | null = null;
/** Keep <html> and the device cache in step with sessionStore.prefs. */
export function watchPrefs(): () => void {
  const run = () => {
    const p = sessionStore.get().prefs;
    if (p === lastPrefs) return;
    lastPrefs = p;
    safeApply(p);
    writeJson(PREFS_KEY, p);
  };
  run();
  return sessionStore.subscribe(run);
}

export function markSignedOut(): void {
  writeJson(USER_KEY, null);
  sessionStore.patch({ status: 'signedOut', user: null, ai: null, quickFindOpen: false });
}

const NO_PROVIDERS: AuthProviders = { google: false, magicLink: false, dev: false };

let accountFor: string | null = null;

/** Settings + AI status for a signed-in user. Failures leave defaults in place (never block). */
export async function loadAccount(): Promise<void> {
  accountFor = sessionStore.get().user?.id ?? null;
  const [settings, ai] = await Promise.allSettled([api.settings(), api.aiStatus()]);
  if (settings.status === 'fulfilled') {
    const s = settings.value;
    sessionStore.patch({
      prefs: { ...DEFAULT_PREFS, ...s.prefs },
      displayName: s.profile.displayName,
      onboarded: s.onboarded,
    });
  }
  if (ai.status === 'fulfilled') sessionStore.patch({ ai: ai.value });
}

export async function refreshAiStatus(): Promise<void> {
  try {
    sessionStore.patch({ ai: await api.aiStatus() });
  } catch {
    /* keep the last known status */
  }
}

/**
 * A sign-in that happens inside the page (dev or email form) flips status without a reload:
 * load that writer's settings then, so prefs and the first-run prompt apply.
 */
export function watchSignIn(): () => void {
  return sessionStore.subscribe(() => {
    const s = sessionStore.get();
    if (s.status !== 'signedIn') {
      if (s.status === 'signedOut') accountFor = null;
      return;
    }
    const id = s.user?.id ?? null;
    if (!id && accountFor !== 'pending') {
      // Signed in without a user object: ask the server who it is.
      accountFor = 'pending';
      api.me().then(
        (me) => {
          if (me.user) sessionStore.patch({ user: me.user, providers: me.providers, auth: me.auth ?? null, displayName: me.user.displayName });
          else markSignedOut();
        },
        () => {
          accountFor = null;
        },
      );
      return;
    }
    if (id && id !== accountFor) {
      accountFor = id;
      writeJson(USER_KEY, s.user);
      void loadAccount();
    }
  });
}

/**
 * Re-read the sign-in facts (role, password, setup) without touching who is signed in.
 * Used after an in-page sign-in, a password change or a refused setup. Never throws.
 */
export async function refreshAuth(): Promise<void> {
  try {
    const me = await api.me();
    sessionStore.patch({ providers: me.providers, auth: me.auth ?? null });
  } catch {
    /* keep what we had */
  }
}

/** Boot: who is signed in. Resolves once sessionStore.status is no longer 'loading'. */
export async function bootSession(): Promise<void> {
  setUnauthorizedHandler(() => {
    if (sessionStore.get().status === 'signedIn') markSignedOut();
  });
  try {
    const me = await api.me();
    if (me.user) {
      writeJson(USER_KEY, me.user);
      sessionStore.patch({ user: me.user, providers: me.providers, auth: me.auth ?? null, displayName: me.user.displayName });
      accountFor = me.user.id;
      await loadAccount();
      sessionStore.patch({ status: 'signedIn' });
    } else {
      writeJson(USER_KEY, null);
      sessionStore.patch({ status: 'signedOut', user: null, providers: me.providers, auth: me.auth ?? null });
    }
  } catch (e) {
    // A network failure (or a server restart) is not a sign-out: keep writing on this device.
    const cached = readJson<User>(USER_KEY);
    if (cached && !(e instanceof ApiError && e.status < 500)) {
      sessionStore.patch({ status: 'signedIn', user: cached, displayName: cached.displayName });
      return;
    }
    sessionStore.patch({ status: 'signedOut', user: null, providers: NO_PROVIDERS });
  }
}
