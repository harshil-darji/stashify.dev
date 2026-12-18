// OWNER: S02 auth. "Continue with Google": OAuth 2.0 authorization-code flow with state, PKCE
// (S256) and a nonce, then full OpenID Connect id_token verification.
//
// ─── Google Cloud console setup (copy into the README) ─────────────────────────────────────
//  1. console.cloud.google.com → APIs & Services → OAuth consent screen: choose External (or
//     Internal for a Workspace org), add your app name, support email and authorised domain.
//     Scopes: openid, email, profile (all non-sensitive; no verification review needed).
//  2. Credentials → Create credentials → OAuth client ID → Application type "Web application".
//  3. Authorised redirect URIs — add exactly:
//         ${PUBLIC_URL}/api/auth/google/callback
//     e.g. https://notes.example.com/api/auth/google/callback
//     For local dev (Vite on 5173 proxies /api to the server):
//         http://localhost:5173/api/auth/google/callback
//     The URI must match PUBLIC_URL byte for byte (scheme, host, port, no trailing slash).
//  4. Authorised JavaScript origins: not needed (the browser never talks to Google directly).
//  5. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (both, or the button stays hidden) and
//     PUBLIC_URL. Restart the server. While the consent screen is in "Testing", only the test
//     users you list can sign in; publish it to open sign-in to everyone.
//  Optional overrides (tests / proxies): GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL, GOOGLE_JWKS_URL.
// ────────────────────────────────────────────────────────────────────────────────────────────
//
// Flow:
//   /start    → random state + PKCE verifier stored in oauth_states (10 min, single use) →
//               302 to Google with code_challenge=S256(verifier) and nonce=H(verifier).
//   /callback → consume state → POST code + verifier + secret to the token endpoint →
//               verify the id_token: RS256 signature against Google's JWKS (cached), iss, aud
//               (and azp), exp/iat with 60s skew, nonce, email_verified → link by google_sub,
//               else by verified email, else create (under the sign-up policy; an invite from
//               /start rides along as oauth_states.invite_hash) → session.
// The client comes from resolveGoogle (googleConfig.ts): env, else the one the owner saved.
import { createHash, createPublicKey, verify as cryptoVerify, type KeyObject, type webcrypto } from 'node:crypto';

type Jwk = webcrypto.JsonWebKey;
import type { Ctx } from '../lib/http';
import { randomToken } from '../lib/ids';
import { ROUTES } from '../../shared/api';
import { safeRedirect } from './redirect';
import { getUser, type UserRow } from './users';
import { HttpError } from '../lib/http';
import { createAccount } from './accounts';

export const OAUTH_STATE_TTL_MS = 10 * 60_000;
export const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
export const GOOGLE_DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_DEFAULT_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const CLOCK_SKEW_S = 60;
const FETCH_TIMEOUT_MS = 10_000;

export type GoogleConfig = NonNullable<Ctx['config']['google']>;

export class GoogleAuthError extends Error {
  constructor(public reason: string) { super(reason); }
}

// ---------- PKCE / nonce ----------

export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
/** Derived from the stored verifier so the schema needs no extra column; Google echoes it in the id_token. */
export const nonceFor = (verifier: string): string => createHash('sha256').update(`nonce:${verifier}`).digest('base64url');

export function googleRedirectUri(ctx: Ctx): string {
  return `${ctx.config.publicUrl}${ROUTES.auth.googleCallback}`;
}

/** Store a fresh state and return the URL to send the browser to. */
export function beginGoogleSignIn(ctx: Ctx, g: GoogleConfig, redirectTo: unknown, inviteHash?: string | null): string {
  const state = randomToken(24);
  const verifier = randomToken(48); // 64 base64url chars: within RFC 7636's 43..128
  const now = ctx.now();
  ctx.db.prepare(
    'INSERT INTO oauth_states (state, code_verifier, redirect_to, created_at, expires_at, invite_hash) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(state, verifier, safeRedirect(redirectTo), now, now + OAUTH_STATE_TTL_MS, inviteHash ?? null);
  const u = new URL(g.authUrl);
  u.searchParams.set('client_id', g.clientId);
  u.searchParams.set('redirect_uri', googleRedirectUri(ctx));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', pkceChallenge(verifier));
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('nonce', nonceFor(verifier));
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

/** Single-use: the row is deleted whether or not it was still valid. */
export function consumeState(ctx: Ctx, state: unknown): { verifier: string; redirectTo: string; inviteHash: string | null } | null {
  if (typeof state !== 'string' || !state || state.length > 200) return null;
  const row = ctx.db.prepare('SELECT code_verifier, redirect_to, expires_at, invite_hash FROM oauth_states WHERE state = ?').get(state) as
    | { code_verifier: string; redirect_to: string | null; expires_at: number; invite_hash: string | null }
    | undefined;
  if (!row) return null;
  const del = ctx.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  if (Number(del.changes) !== 1) return null; // lost a race with a concurrent callback
  if (row.expires_at <= ctx.now()) return null;
  return { verifier: row.code_verifier, redirectTo: safeRedirect(row.redirect_to), inviteHash: row.invite_hash };
}

// ---------- token exchange ----------

export async function exchangeCode(ctx: Ctx, g: GoogleConfig, code: string, verifier: string): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: g.clientId,
    client_secret: g.clientSecret,
    redirect_uri: googleRedirectUri(ctx),
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });
  let res: Response;
  try {
    res = await fetch(g.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch {
    throw new GoogleAuthError('token_unreachable');
  }
  if (!res.ok) throw new GoogleAuthError(`token_status_${res.status}`);
  const json = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!json || typeof json.id_token !== 'string') throw new GoogleAuthError('no_id_token');
  return json.id_token;
}

// ---------- JWKS ----------

export type KeyResolver = (kid: string) => Promise<KeyObject | null>;

export function jwksUrlFor(g: GoogleConfig, env: NodeJS.ProcessEnv = process.env): string {
  if (env.GOOGLE_JWKS_URL) return env.GOOGLE_JWKS_URL;
  if (g.tokenUrl === GOOGLE_DEFAULT_TOKEN_URL) return GOOGLE_DEFAULT_JWKS_URL;
  // A non-Google token URL (tests, a proxy): its keys live at the same origin.
  return new URL('/oauth2/v3/certs', g.tokenUrl).toString();
}

const jwksCache = new Map<string, { keys: Map<string, KeyObject>; expires: number; fetchedAt: number }>();

/** Tests: forget cached keys. */
export function clearJwksCache(): void {
  jwksCache.clear();
}

async function fetchJwks(url: string): Promise<{ keys: Map<string, KeyObject>; maxAgeMs: number }> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
  } catch {
    throw new GoogleAuthError('jwks_unreachable');
  }
  if (!res.ok) throw new GoogleAuthError(`jwks_status_${res.status}`);
  const body = (await res.json().catch(() => null)) as { keys?: (Jwk & { kid?: string; use?: string })[] } | null;
  const keys = new Map<string, KeyObject>();
  for (const k of body?.keys ?? []) {
    if (k.kty !== 'RSA' || !k.kid || (k.use && k.use !== 'sig')) continue;
    try { keys.set(k.kid, createPublicKey({ key: k, format: 'jwk' })); } catch { /* skip malformed key */ }
  }
  const m = /max-age=(\d+)/i.exec(res.headers.get('cache-control') ?? '');
  const maxAgeMs = Math.min(Math.max(m ? Number(m[1]) * 1000 : 3600_000, 60_000), 24 * 3600_000);
  return { keys, maxAgeMs };
}

/** Cached JWKS lookup; an unknown kid refetches (at most once a minute) to follow key rotation. */
export function jwksResolver(url: string): KeyResolver {
  return async (kid) => {
    const now = Date.now();
    let entry = jwksCache.get(url);
    const stale = !entry || entry.expires <= now;
    const unknownKid = !!entry && !entry.keys.has(kid) && now - entry.fetchedAt > 60_000;
    if (stale || unknownKid) {
      const fresh = await fetchJwks(url);
      entry = { keys: fresh.keys, expires: now + fresh.maxAgeMs, fetchedAt: now };
      jwksCache.set(url, entry);
    }
    return entry!.keys.get(kid) ?? null;
  };
}

// ---------- id_token verification ----------

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
}

function b64json(part: string): Record<string, unknown> {
  const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
  return v as Record<string, unknown>;
}

export async function verifyIdToken(
  idToken: string,
  o: { clientId: string; nonce: string; nowMs: number; keyFor: KeyResolver },
): Promise<GoogleIdentity> {
  const parts = idToken.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) throw new GoogleAuthError('malformed');
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = b64json(parts[0]);
    claims = b64json(parts[1]);
  } catch {
    throw new GoogleAuthError('malformed');
  }
  // Only RS256: rejects "none" and HS256-with-public-key confusion.
  if (header.alg !== 'RS256') throw new GoogleAuthError('bad_alg');
  if (typeof header.kid !== 'string' || !header.kid) throw new GoogleAuthError('no_kid');
  const key = await o.keyFor(header.kid);
  if (!key) throw new GoogleAuthError('unknown_kid');
  const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new GoogleAuthError('bad_signature');

  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.includes(claims.iss)) throw new GoogleAuthError('bad_iss');
  const aud = claims.aud;
  const audOk = typeof aud === 'string' ? aud === o.clientId : Array.isArray(aud) && aud.includes(o.clientId);
  if (!audOk) throw new GoogleAuthError('bad_aud');
  if (Array.isArray(aud) && aud.length > 1 && claims.azp !== o.clientId) throw new GoogleAuthError('bad_azp');
  if (claims.azp !== undefined && claims.azp !== o.clientId) throw new GoogleAuthError('bad_azp');
  const nowS = Math.floor(o.nowMs / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S <= nowS) throw new GoogleAuthError('expired');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_S > nowS) throw new GoogleAuthError('bad_iat');
  if (claims.nonce !== o.nonce) throw new GoogleAuthError('bad_nonce');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new GoogleAuthError('no_sub');
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) throw new GoogleAuthError('no_email');
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new GoogleAuthError('email_unverified');
  const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const picture = str(claims.picture, 2048);
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: str(claims.name, 120),
    picture: picture && picture.startsWith('https://') ? picture : null,
  };
}

// ---------- account linking ----------

/**
 * Find the user for a verified Google identity: by google_sub, else by verified email (and link
 * the sub), else create one. An email account already linked to a *different* Google account
 * is refused rather than silently re-linked. Creating an account follows the sign-up policy
 * (GoogleAuthError 'closed' when refused); existing accounts are unaffected.
 */
export function linkGoogleUser(ctx: Ctx, id: GoogleIdentity, inviteHash?: string | null): UserRow {
  const db = ctx.db;
  const now = ctx.now();
  const bySub = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(id.sub) as UserRow | undefined;
  if (bySub) {
    if (!bySub.avatar_url && id.picture) db.prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?').run(id.picture, now, bySub.id);
    return getUser(db, bySub.id)!;
  }
  const byEmail = db.prepare('SELECT * FROM users WHERE email = ?').get(id.email) as UserRow | undefined;
  if (byEmail) {
    if (byEmail.google_sub && byEmail.google_sub !== id.sub) throw new GoogleAuthError('email_linked_elsewhere');
    db.prepare(
      'UPDATE users SET google_sub = ?, display_name = COALESCE(display_name, ?), avatar_url = COALESCE(avatar_url, ?), updated_at = ? WHERE id = ?',
    ).run(id.sub, id.name, id.picture, now, byEmail.id);
    return getUser(db, byEmail.id)!;
  }
  try {
    return createAccount(ctx, { email: id.email, name: id.name, avatarUrl: id.picture, googleSub: id.sub, invite: { hash: inviteHash } }).user;
  } catch (e) {
    if (e instanceof HttpError) throw new GoogleAuthError(e.code === 'account_exists' ? 'account_race' : 'closed');
    throw e;
  }
}

/** Whole callback: state → code exchange → verify → user. Throws GoogleAuthError on any failure. */
export async function completeGoogleSignIn(
  ctx: Ctx,
  g: GoogleConfig,
  q: { code: unknown; state: unknown },
  keyFor: KeyResolver = jwksResolver(jwksUrlFor(g)),
): Promise<{ user: UserRow; redirectTo: string }> {
  const st = consumeState(ctx, q.state);
  if (!st) throw new GoogleAuthError('bad_state');
  if (typeof q.code !== 'string' || !q.code || q.code.length > 2048) throw new GoogleAuthError('no_code');
  const idToken = await exchangeCode(ctx, g, q.code, st.verifier);
  const identity = await verifyIdToken(idToken, { clientId: g.clientId, nonce: nonceFor(st.verifier), nowMs: ctx.now(), keyFor });
  return { user: linkGoogleUser(ctx, identity, st.inviteHash), redirectTo: st.redirectTo };
}
