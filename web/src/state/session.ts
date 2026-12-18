// OWNER: S19 app-shell (planner contract, frozen exports). App-wide state: who is signed in,
// their prefs, AI availability. Loaded once by the shell; settings (S14) writes prefs back.
import { createStore } from '../lib/store';
import type { AuthProviders } from '../../../shared/api';
import type { AuthState } from '../../../shared/auth';
import { DEFAULT_PREFS, type AiStatus, type Prefs, type User } from '../../../shared/types';

export interface SessionState {
  status: 'loading' | 'signedOut' | 'signedIn';
  user: User | null;
  providers: AuthProviders;
  /** Sign-in facts from GET /api/auth/me (owner setup, sign-ups, role); null until known. */
  auth: AuthState | null;
  prefs: Prefs;
  displayName: string | null;
  onboarded: boolean;
  ai: AiStatus | null;
  /** Sidebar open (desktop) — hidden by default for a calm page. */
  sidebarOpen: boolean;
  quickFindOpen: boolean;
}

export const sessionStore = createStore<SessionState>({
  status: 'loading',
  user: null,
  providers: { google: false, magicLink: false, dev: false },
  auth: null,
  prefs: DEFAULT_PREFS,
  displayName: null,
  onboarded: true,
  ai: null,
  sidebarOpen: false,
  quickFindOpen: false,
});
