// OWNER: Slice 0 (contracts). Frozen; add-only through the coordinator.
import type { ID, Millis, User } from './types';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
export const INVITE_TTL_MS = 7 * 24 * 3600_000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 5 * 60_000;
/** A first password can be set only this soon after signing in. */
export const RECENT_SIGNIN_MS = 10 * 60_000;

export type Role = 'owner' | 'member';
export type SignupPolicy = 'open' | 'invite';
export type SignInMethod = 'setup' | 'password' | 'magic' | 'google' | 'pairing' | 'dev' | 'invite';

/**
 * When to ask for sign-in (owner only, Settings > People & access; SIGN_IN_MODE wins).
 *   always: everyone signs in.
 *   home:   this computer and the home network are signed in as the owner automatically.
 *   never:  anyone who can open the address is signed in as the owner.
 */
export type SignInMode = 'always' | 'home' | 'never';
export const SIGN_IN_MODES: readonly SignInMode[] = ['always', 'home', 'never'];

/** Extra sign-in facts on GET /api/auth/me as MeResponse.auth (providers stays unchanged). */
export interface AuthState {
  /** No account exists yet: the sign-in page shows owner setup. */
  needsSetup: boolean;
  /** OWNER_SETUP_TOKEN is set, so the setup form asks for it. */
  setupNeedsToken: boolean;
  /** Effective policy; always 'open' while dev login is enabled. */
  signups: SignupPolicy;
  /** Password sign-in and pairing codes are always available once an account exists. */
  password: true;
  pairing: true;
  /** Signed-in only, else null. */
  role: Role | null;
  hasPassword: boolean | null;
  /** The sign-in mode in force. */
  signInMode?: SignInMode;
  /** This request was signed in automatically as the owner (no session cookie): no "Sign out". */
  autoSignIn?: boolean;
  /** Owner setup may skip the password (this request would be signed in automatically later). */
  passwordOptional?: boolean;
}

/** password may be left out (or empty) when AuthState.passwordOptional is true; the mode then starts as 'home'. */
export interface SetupRequest { email: string; password?: string | null; displayName?: string | null; setupToken?: string }
export interface PasswordSignInRequest { email: string; password: string }
export interface PasswordSignUpRequest { email: string; password: string; displayName?: string | null; invite?: string }
export interface SetPasswordRequest { currentPassword?: string; password: string; /** default true */ signOutOthers?: boolean }
/** DELETE /api/account/password (owner only). */
export interface RemovePasswordRequest { currentPassword: string }
export interface AuthUserResponse { user: User }
export interface PairingCodeResponse { code: string; expiresAt: Millis }
export interface PairRedeemRequest { code: string }
export interface InviteInfo { valid: boolean; email: string | null; expiresAt: Millis | null }

export interface Device {
  id: ID;
  name: string;
  method: SignInMethod | null;
  userAgent: string | null;
  createdAt: Millis;
  lastSeenAt: Millis;
  expiresAt: Millis;
  current: boolean;
}
export interface DevicesResponse { devices: Device[] }
export interface DevicePatch { name: string }

export interface InviteSummary {
  id: ID;
  email: string | null;
  createdAt: Millis;
  expiresAt: Millis;
  usedAt: Millis | null;
  usedByEmail: string | null;
}
export interface CreateInviteRequest { email?: string | null }
/** url is returned once; the server keeps only a hash of the token. */
export interface CreateInviteResponse { invite: InviteSummary; url: string }
export interface MemberSummary { id: ID; email: string; displayName: string | null; role: Role; createdAt: Millis; hasPassword: boolean }

export type GoogleClientSource = 'env' | 'settings' | null;
export interface GoogleClientState {
  source: GoogleClientSource;
  clientId: string | null;
  /** The secret is never returned. */
  hasSecret: boolean;
  /** `${PUBLIC_URL}/api/auth/google/callback`, to paste into Google Cloud. */
  redirectUri: string;
}
export interface SignInModeState {
  /** In force right now. */
  mode: SignInMode;
  /** What the owner chose (or the default). */
  stored: SignInMode;
  /** SIGN_IN_MODE is set on the server, so it can't be changed here. */
  fromEnv: boolean;
  /** The owner has a password. */
  ownerHasPassword: boolean;
  /** The owner can get in another way without a password (Google linked, or email links on). */
  ownerOtherWayIn: boolean;
}
export interface AccessSettings {
  signups: SignupPolicy;
  storedSignups: SignupPolicy;
  /** Dev login is on, so sign-ups are open whatever is stored. */
  signupsForcedOpen: boolean;
  google: GoogleClientState;
  invites: InviteSummary[];
  members: MemberSummary[];
  signIn: SignInModeState;
}
/** Send either or both. confirmNever must be true to switch to 'never'. */
export interface AccessPatch { signups?: SignupPolicy; signInMode?: SignInMode; confirmNever?: boolean }
export interface GoogleClientPut { clientId: string; clientSecret: string }

export type AuthErrorCode =
  | 'bad_credentials' | 'locked' | 'already_set_up' | 'setup_token' | 'signups_closed'
  | 'invite_invalid' | 'account_exists' | 'weak_password' | 'bad_code' | 'wrong_password'
  | 'reauth_required' | 'owner_only' | 'bad_origin' | 'owner_has_members'
  | 'would_lock_out' | 'sign_in_mode_env' | 'confirm_required' | 'no_password';

export const AUTH_ROUTES = {
  setup: '/api/auth/setup',
  passwordSignIn: '/api/auth/password/signin',
  passwordSignUp: '/api/auth/password/signup',
  pairRedeem: '/api/auth/pair/redeem',
  invite: (token: string) => `/api/auth/invite?token=${encodeURIComponent(token)}`,
  // signed in
  password: '/api/account/password',
  pairingCode: '/api/account/pairing-code',
  devices: '/api/devices',
  device: (id: ID) => `/api/devices/${id}`,
  revokeOthers: '/api/devices/revoke-others',
  // owner
  access: '/api/admin/access',
  googleClient: '/api/admin/google',
  invites: '/api/admin/invites',
  inviteItem: (id: ID) => `/api/admin/invites/${id}`,
} as const;

export const SIGNIN_PAGES = {
  invite: (token: string) => `/signin?invite=${encodeURIComponent(token)}`,
  pair: '/signin?pair=1',
} as const;
