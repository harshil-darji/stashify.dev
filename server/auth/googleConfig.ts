// OWNER: Slice A (auth server). Which Google OAuth client to use.
// GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET in env win. Otherwise the owner can save a client in
// Settings: the id in instance_settings.google_client_id, the secret sealed at rest in
// instance_settings.google_client_secret (AAD instance:google_client_secret). The secret is
// never returned by any API. A secret that can't be unsealed (lost key file) turns Google off.
import type { Ctx } from '../lib/http';
import { seal, unseal, SealedError } from '../lib/sealed';
import { tx } from '../db/index';
import { getInstanceSetting, setInstanceSetting, deleteInstanceSetting } from '../settings/instance';
import { googleRedirectUri, type GoogleConfig } from './google';
import type { GoogleClientState } from '../../shared/auth';

export const GOOGLE_CLIENT_ID_KEY = 'google_client_id';
export const GOOGLE_CLIENT_SECRET_KEY = 'google_client_secret';
export const GOOGLE_SECRET_AAD = 'instance:google_client_secret';

const DEFAULT_ENDPOINTS = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
};

let warnedUnseal = false;

/** The Google client in force, or null when Google sign-in is off. */
export function resolveGoogle(ctx: Ctx): GoogleConfig | null {
  if (ctx.config.google) return ctx.config.google;
  const clientId = getInstanceSetting(ctx.db, GOOGLE_CLIENT_ID_KEY);
  const sealed = getInstanceSetting(ctx.db, GOOGLE_CLIENT_SECRET_KEY);
  if (!clientId || !sealed) return null;
  let clientSecret: string;
  try {
    clientSecret = unseal(ctx.config, sealed, GOOGLE_SECRET_AAD);
  } catch (e) {
    if (!(e instanceof SealedError)) throw e;
    if (!warnedUnseal && ctx.config.env !== 'test') {
      warnedUnseal = true;
      console.warn('[google] the saved client secret could not be unsealed (was the .sealing-key file lost?). Google sign-in is off until the owner saves it again.');
    }
    return null;
  }
  return { clientId, clientSecret, ...(ctx.config.googleEndpoints ?? DEFAULT_ENDPOINTS) };
}

/** What the owner's Settings page shows (never the secret). */
export function googleClientState(ctx: Ctx): GoogleClientState {
  const redirectUri = googleRedirectUri(ctx);
  if (ctx.config.google) return { source: 'env', clientId: ctx.config.google.clientId, hasSecret: true, redirectUri };
  const clientId = getInstanceSetting(ctx.db, GOOGLE_CLIENT_ID_KEY);
  const hasSecret = !!getInstanceSetting(ctx.db, GOOGLE_CLIENT_SECRET_KEY);
  if (!clientId && !hasSecret) return { source: null, clientId: null, hasSecret: false, redirectUri };
  return { source: 'settings', clientId, hasSecret, redirectUri };
}

export function saveGoogleClient(ctx: Ctx, clientId: string, clientSecret: string): void {
  const sealed = seal(ctx.config, clientSecret, GOOGLE_SECRET_AAD);
  const now = ctx.now();
  tx(ctx.db, () => {
    setInstanceSetting(ctx.db, GOOGLE_CLIENT_ID_KEY, clientId, now);
    setInstanceSetting(ctx.db, GOOGLE_CLIENT_SECRET_KEY, sealed, now);
  });
}

export function clearGoogleClient(ctx: Ctx): void {
  tx(ctx.db, () => {
    deleteInstanceSetting(ctx.db, GOOGLE_CLIENT_ID_KEY);
    deleteInstanceSetting(ctx.db, GOOGLE_CLIENT_SECRET_KEY);
  });
}
