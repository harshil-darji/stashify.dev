// OWNER: Slice D (web sign-in, devices, access). Typed client for every AUTH_ROUTES entry,
// built on the shared `request()` so 401 handling and error parsing stay in one place.
import {
  AUTH_ROUTES,
  type AccessPatch, type AccessSettings, type AuthUserResponse, type CreateInviteRequest,
  type CreateInviteResponse, type Device, type DevicePatch, type DevicesResponse, type GoogleClientPut,
  type InviteInfo, type PairingCodeResponse, type PairRedeemRequest, type PasswordSignInRequest,
  type PasswordSignUpRequest, type RemovePasswordRequest, type SetPasswordRequest, type SetupRequest,
} from '../../../shared/auth';
import { ROUTES, type MagicRequest, type MagicResponse } from '../../../shared/api';
import { ApiError, request } from './api';

/** POST /api/auth/magic/request also takes the invite token (section c); MagicRequest predates it. */
export interface MagicRequestWithInvite extends MagicRequest { invite?: string }

export const authApi = {
  // public
  setup: (b: SetupRequest) => request<AuthUserResponse>('POST', AUTH_ROUTES.setup, b),
  passwordSignIn: (b: PasswordSignInRequest) => request<AuthUserResponse>('POST', AUTH_ROUTES.passwordSignIn, b),
  passwordSignUp: (b: PasswordSignUpRequest) => request<AuthUserResponse>('POST', AUTH_ROUTES.passwordSignUp, b),
  pairRedeem: (b: PairRedeemRequest) => request<AuthUserResponse>('POST', AUTH_ROUTES.pairRedeem, b),
  invite: (token: string) => request<InviteInfo>('GET', AUTH_ROUTES.invite(token)),
  magicRequest: (b: MagicRequestWithInvite) => request<MagicResponse>('POST', ROUTES.auth.magicRequest, b),
  // signed in
  setPassword: (b: SetPasswordRequest) => request<{ ok: true }>('PUT', AUTH_ROUTES.password, b),
  /** Owner only. */
  removePassword: (b: RemovePasswordRequest) => request<{ ok: true }>('DELETE', AUTH_ROUTES.password, b),
  pairingCode: () => request<PairingCodeResponse>('POST', AUTH_ROUTES.pairingCode, {}),
  devices: () => request<DevicesResponse>('GET', AUTH_ROUTES.devices),
  renameDevice: (id: string, b: DevicePatch) => request<{ device: Device }>('PATCH', AUTH_ROUTES.device(id), b),
  revokeDevice: (id: string) => request<null>('DELETE', AUTH_ROUTES.device(id)),
  revokeOthers: () => request<{ revoked: number }>('POST', AUTH_ROUTES.revokeOthers, {}),
  // owner
  access: () => request<AccessSettings>('GET', AUTH_ROUTES.access),
  patchAccess: (b: AccessPatch) => request<AccessSettings>('PATCH', AUTH_ROUTES.access, b),
  putGoogle: (b: GoogleClientPut) => request<AccessSettings>('PUT', AUTH_ROUTES.googleClient, b),
  deleteGoogle: () => request<AccessSettings>('DELETE', AUTH_ROUTES.googleClient),
  createInvite: (b: CreateInviteRequest) => request<CreateInviteResponse>('POST', AUTH_ROUTES.invites, b),
  deleteInvite: (id: string) => request<null>('DELETE', AUTH_ROUTES.inviteItem(id)),
};

/** The Google start link, carrying where to land and any invite. */
export function googleStartHref(redirectTo?: string, invite?: string | null): string {
  const p = new URLSearchParams();
  if (redirectTo) p.set('redirectTo', redirectTo);
  if (invite) p.set('invite', invite);
  const s = p.toString();
  return `${ROUTES.auth.googleStart}${s ? `?${s}` : ''}`;
}

/** The server's error code, when the failure came from it. */
export function errorCode(e: unknown): string | null {
  return e instanceof ApiError ? e.code : null;
}

/** Whole minutes until a `locked` sign-in opens again (at least 1). */
export function lockedMinutes(e: unknown): number {
  const body = e instanceof ApiError ? (e.body as { retryAfterMs?: unknown } | null) : null;
  const ms = typeof body?.retryAfterMs === 'number' ? body.retryAfterMs : 5 * 60_000;
  return Math.max(1, Math.ceil(ms / 60_000));
}
