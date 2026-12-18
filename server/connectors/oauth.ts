// OWNER: Slice B (connectors server). OAuth for MCP servers, on the SDK's auth() flow.
//
// - Dynamic client registration (RFC 7591) with PKCE for most entries; owner-entered clients
//   ("manual") for vendors that need a registered app.
// - The flow state (PKCE verifier, client, discovery) is sealed in connector_oauth_flows for
//   10 minutes and used once. The callback must come from the same signed-in user.
// - Tokens are sealed per connection and refreshed under a per-connection lock, so concurrent
//   callers share one refresh.
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Ctx } from '../lib/http';
import { HttpError } from '../lib/http';
import { randomToken } from '../lib/ids';
import { sealJson, unsealJson } from '../lib/sealed';
import { APP_NAME } from '../../shared/brand';
import { CONNECTOR_ROUTES, OAUTH_FLOW_TTL_MS, type ConnectStartResponse } from '../../shared/connectors';
import {
  getConnection, getManualClient, loadCredentials, saveCredentials, updateConnection, upsertConnection, resolveTarget,
  type ConnectionRow, type ManualClient, type OAuthCredentials, type StoredTokens, type Target,
} from './store';
import { BlockedFetchError, guardedFetch, oauthAvailable, type FetchFn } from './urls';

/** A refresh would need the person to sign in again. */
export class NeedsReauthError extends Error {}

export function redirectUri(ctx: Ctx): string {
  return `${ctx.config.publicUrl}${CONNECTOR_ROUTES.oauthCallback}`;
}

interface ProviderData {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: StoredTokens;
  codeVerifier?: string;
  discoveryState?: OAuthDiscoveryState;
}

interface ProviderOptions {
  redirectUrl: string;
  publicUrl: string;
  target: Target;
  manual: ManualClient | null;
  mode: 'interactive' | 'refresh';
  state?: string;
  scope?: string;
  data: ProviderData;
  now: () => number;
}

/** Holds one connection's OAuth state in memory while the SDK runs a step of the flow. */
export class StoredOAuthProvider implements OAuthClientProvider {
  readonly data: ProviderData;
  authorizationUrl: URL | null = null;

  constructor(private readonly o: ProviderOptions) {
    this.data = o.data;
  }

  get redirectUrl(): string { return this.o.redirectUrl; }

  get clientMetadata(): OAuthClientMetadata {
    const secret = !!this.o.manual?.clientSecret;
    return {
      client_name: APP_NAME,
      client_uri: this.o.publicUrl,
      redirect_uris: [this.o.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: secret ? 'client_secret_post' : 'none',
      ...(this.o.scope ? { scope: this.o.scope } : {}),
    };
  }

  private get isManual(): boolean {
    return this.o.target.entry?.oauth?.registration === 'manual';
  }

  state(): string { return this.o.state ?? ''; }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.isManual) {
      const m = this.o.manual;
      if (!m) return undefined;
      // Unstamped on purpose: a registered client is not tied to one discovery result.
      return { client_id: m.clientId, ...(m.clientSecret ? { client_secret: m.clientSecret } : {}) };
    }
    return this.data.clientInformation;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    if (this.isManual) {
      // The SDK may stamp the owner's client with the issuer; registering a new one is not allowed.
      if (info.client_id !== this.o.manual?.clientId) throw new Error('This app uses a client the owner registered.');
      return;
    }
    this.data.clientInformation = info;
  }

  tokens(): OAuthTokens | undefined { return this.data.tokens; }

  saveTokens(tokens: OAuthTokens): void {
    this.data.tokens = { ...tokens, obtainedAt: this.o.now() };
  }

  redirectToAuthorization(url: URL): void {
    if (this.o.mode === 'refresh') throw new NeedsReauthError('Sign in again to keep using this app.');
    if (this.o.target.custom && url.origin !== new URL(this.o.target.url).origin) {
      throw new BlockedFetchError('The sign-in page is not on the app server\'s own address.');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedFetchError('Unexpected sign-in address.');
    for (const [k, v] of Object.entries(this.o.target.entry?.oauth?.authorizationParams ?? {})) url.searchParams.set(k, v);
    this.authorizationUrl = url;
  }

  saveCodeVerifier(v: string): void { this.data.codeVerifier = v; }

  codeVerifier(): string {
    if (!this.data.codeVerifier) throw new Error('No sign-in is in progress.');
    return this.data.codeVerifier;
  }

  saveDiscoveryState(s: OAuthDiscoveryState): void { this.data.discoveryState = s; }
  discoveryState(): OAuthDiscoveryState | undefined { return this.data.discoveryState; }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all' || scope === 'client') this.data.clientInformation = undefined;
    if (scope === 'all' || scope === 'tokens') this.data.tokens = undefined;
    if (scope === 'all' || scope === 'verifier') this.data.codeVerifier = undefined;
    if (scope === 'all' || scope === 'discovery') this.data.discoveryState = undefined;
  }
}

export function scopeFor(target: Target): string | undefined {
  const s = target.entry?.oauth?.scopes;
  return s?.length ? s.join(' ') : undefined;
}

/** guardedFetch for a target's OAuth requests: custom servers stay on their own origin. */
export function oauthFetch(ctx: Ctx, target: Target): FetchFn {
  const allowLoopback = !!ctx.config.connectors?.allowLoopback;
  return target.custom
    ? guardedFetch({ custom: true, allowLoopback, sameOrigin: new URL(target.url).origin })
    : guardedFetch({ custom: false, allowLoopback });
}

/** Wraps a fetch so we can tell a network or server failure from a refusal (the SDK hides both). */
function tracked(fn: FetchFn): { fetchFn: FetchFn; failed: () => boolean } {
  let failed = false;
  return {
    fetchFn: async (u, init) => {
      try {
        const res = await fn(u, init);
        if (res.status >= 500) failed = true;
        return res;
      } catch (e) { failed = true; throw e; }
    },
    failed: () => failed,
  };
}

function isNetworkError(e: unknown): boolean {
  const err = e as { name?: string; cause?: unknown };
  return e instanceof TypeError || err?.name === 'AbortError' || err?.name === 'TimeoutError';
}

function clip(s: string, n = 200): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function connectError(target: Target, e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (isNetworkError(e)) {
    return new HttpError(502, 'server_unreachable', `Could not reach ${target.name}. Try again in a moment.`);
  }
  const msg = e instanceof Error ? e.message : String(e);
  return new HttpError(502, 'oauth_failed', `Signing in to ${target.name} failed: ${clip(msg)}`);
}

function sweepFlows(ctx: Ctx): void {
  ctx.db.prepare('DELETE FROM connector_oauth_flows WHERE expires_at <= ?').run(ctx.now());
}

interface SealedFlow {
  connectorId: string;
  codeVerifier: string;
  clientInformation: OAuthClientInformationMixed | null;
  discoveryState: OAuthDiscoveryState | null;
}

function providerFor(ctx: Ctx, target: Target, mode: 'interactive' | 'refresh', data: ProviderData, state?: string): StoredOAuthProvider {
  const manual = target.entry?.oauth?.registration === 'manual' ? getManualClient(ctx, target.id) : null;
  return new StoredOAuthProvider({
    redirectUrl: redirectUri(ctx),
    publicUrl: ctx.config.publicUrl,
    target,
    manual,
    mode,
    state,
    scope: scopeFor(target),
    data,
    now: ctx.now,
  });
}

/**
 * Starts sign-in for `target`. Returns the vendor's authorization URL (the popup opens it),
 * or needs_client when a manual entry has no client saved yet.
 */
export async function beginConnect(ctx: Ctx, userId: string, target: Target): Promise<ConnectStartResponse> {
  if (!oauthAvailable(ctx.config)) {
    throw new HttpError(400, 'https_required', 'Signing in to apps needs this site to run on https://.');
  }
  if (target.entry?.oauth?.registration === 'manual' && !getManualClient(ctx, target.id)) {
    return { status: 'needs_client', redirectUri: redirectUri(ctx) };
  }
  sweepFlows(ctx);
  const conn = upsertConnection(ctx, userId, target, 'oauth');
  const prior = loadCredentials(ctx, conn);
  const reuseClient = prior?.kind === 'oauth' && target.entry?.oauth?.registration !== 'manual' ? prior.clientInformation ?? undefined : undefined;
  const state = randomToken(32);
  const provider = providerFor(ctx, target, 'interactive', { clientInformation: reuseClient }, state);
  try {
    await auth(provider, { serverUrl: target.url, scope: scopeFor(target), fetchFn: oauthFetch(ctx, target) });
  } catch (e) {
    const err = connectError(target, e);
    updateConnection(ctx, conn.id, { last_error: err.message });
    throw err;
  }
  if (!provider.authorizationUrl || !provider.data.codeVerifier) {
    throw new HttpError(502, 'oauth_failed', `${target.name} did not start a sign-in.`);
  }
  const flow: SealedFlow = {
    connectorId: target.id,
    codeVerifier: provider.data.codeVerifier,
    clientInformation: provider.data.clientInformation ?? null,
    discoveryState: provider.data.discoveryState ?? null,
  };
  const now = ctx.now();
  ctx.db.prepare(
    `INSERT INTO connector_oauth_flows (state, user_id, connection_id, flow_sealed, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(state, userId, conn.id, sealJson(ctx.config, flow, `flow:${state}`), now, now + OAUTH_FLOW_TTL_MS);
  return { status: 'authorize', authorizationUrl: provider.authorizationUrl.href };
}

/** Thrown by finishConnect; the callback redirects with this code. */
export class ConnectFailed extends Error {
  constructor(public code: 'oauth_failed' | 'server_unreachable', message: string, public connectorId: string | null = null) {
    super(message);
  }
}

interface FlowRow { state: string; user_id: string; connection_id: string; flow_sealed: string; expires_at: number }

/**
 * Finishes the callback: the flow is deleted first (single use), then checked against the
 * signed-in user, then the code is exchanged. Leaves the connection 'connected'.
 */
export async function finishConnect(
  ctx: Ctx, userId: string, q: { state?: string; code?: string; error?: string },
): Promise<{ connection: ConnectionRow; target: Target }> {
  const state = typeof q.state === 'string' ? q.state : '';
  if (!state || state.length > 200) throw new ConnectFailed('oauth_failed', 'The sign-in link is not valid.');
  const row = ctx.db.prepare('DELETE FROM connector_oauth_flows WHERE state = ? RETURNING state, user_id, connection_id, flow_sealed, expires_at')
    .get(state) as FlowRow | undefined;
  if (!row || row.expires_at <= ctx.now()) throw new ConnectFailed('oauth_failed', 'That sign-in expired or was already used.');
  if (row.user_id !== userId) throw new ConnectFailed('oauth_failed', 'That sign-in was started by another account.');
  let flow: SealedFlow;
  try { flow = unsealJson<SealedFlow>(ctx.config, row.flow_sealed, `flow:${state}`); } catch {
    throw new ConnectFailed('oauth_failed', 'That sign-in could not be read.');
  }
  const conn = getConnection(ctx, userId, row.connection_id);
  const target = conn ? resolveTarget(ctx, conn.connector_id) : null;
  if (!conn || !target) throw new ConnectFailed('oauth_failed', 'That app is no longer available.', flow.connectorId);
  if (q.error || !q.code) {
    const why = q.error ? `${target.name} said: ${clip(String(q.error), 80)}` : 'No sign-in code came back.';
    updateConnection(ctx, conn.id, { last_error: why });
    throw new ConnectFailed('oauth_failed', why, target.id);
  }
  const provider = providerFor(ctx, target, 'interactive', {
    clientInformation: flow.clientInformation ?? undefined,
    codeVerifier: flow.codeVerifier,
    discoveryState: flow.discoveryState ?? undefined,
  }, state);
  try {
    await auth(provider, {
      serverUrl: target.url, authorizationCode: String(q.code), scope: scopeFor(target), fetchFn: oauthFetch(ctx, target),
    });
  } catch (e) {
    const err = connectError(target, e);
    updateConnection(ctx, conn.id, { last_error: err.message });
    throw new ConnectFailed(err.code === 'server_unreachable' ? 'server_unreachable' : 'oauth_failed', err.message, target.id);
  }
  const tokens = provider.data.tokens;
  if (!tokens?.access_token) throw new ConnectFailed('oauth_failed', `${target.name} did not return a token.`, target.id);
  const creds: OAuthCredentials = {
    kind: 'oauth',
    clientInformation: target.entry?.oauth?.registration === 'manual' ? null : provider.data.clientInformation ?? null,
    tokens,
    ...(provider.data.discoveryState ? { discoveryState: provider.data.discoveryState } : {}),
    ...(scopeFor(target) ? { scope: scopeFor(target) } : {}),
  };
  saveCredentials(ctx, conn.id, creds);
  updateConnection(ctx, conn.id, { status: 'connected', auth_kind: 'oauth', last_error: null });
  return { connection: getConnection(ctx, userId, conn.id)!, target };
}

// ---------- access tokens and refresh ----------

const REFRESH_EARLY_MS = 60_000;
const refreshing = new Map<string, Promise<string | null>>();

function expiresAt(t: StoredTokens): number | null {
  return typeof t.expires_in === 'number' && Number.isFinite(t.expires_in) ? t.obtainedAt + t.expires_in * 1000 : null;
}

function nearExpiry(ctx: Ctx, t: StoredTokens): boolean {
  const at = expiresAt(t);
  return at !== null && at - REFRESH_EARLY_MS <= ctx.now();
}

export function markNeedsAuth(ctx: Ctx, connectionId: string, message: string): void {
  updateConnection(ctx, connectionId, { status: 'needs_auth', last_error: message });
}

function rowById(ctx: Ctx, id: string): ConnectionRow | null {
  return (ctx.db.prepare('SELECT * FROM connector_connections WHERE id = ?').get(id) as ConnectionRow | undefined) ?? null;
}

async function doRefresh(ctx: Ctx, connectionId: string, staleToken: string | null): Promise<string | null> {
  const row = rowById(ctx, connectionId);
  if (!row) return null;
  const creds = loadCredentials(ctx, row);
  if (!creds || creds.kind !== 'oauth') { markNeedsAuth(ctx, connectionId, 'Sign in again to keep using this app.'); return null; }
  // Someone else refreshed while we waited.
  if (creds.tokens.access_token !== staleToken && !nearExpiry(ctx, creds.tokens)) return creds.tokens.access_token;
  const target = resolveTarget(ctx, row.connector_id);
  if (!target || !creds.tokens.refresh_token) {
    markNeedsAuth(ctx, connectionId, 'Sign in again to keep using this app.');
    return null;
  }
  const provider = providerFor(ctx, target, 'refresh', {
    clientInformation: creds.clientInformation ?? undefined,
    tokens: creds.tokens,
    discoveryState: creds.discoveryState,
  });
  const t = tracked(oauthFetch(ctx, target));
  try {
    await auth(provider, { serverUrl: target.url, scope: creds.scope ?? scopeFor(target), fetchFn: t.fetchFn });
  } catch (e) {
    if (t.failed() || isNetworkError(e)) {
      updateConnection(ctx, connectionId, { last_error: `Could not reach ${target.name} to renew access.` });
      const stillValid = (expiresAt(creds.tokens) ?? Infinity) > ctx.now() && creds.tokens.access_token !== staleToken;
      return stillValid ? creds.tokens.access_token : null;
    }
    const msg = e instanceof NeedsReauthError || e instanceof OAuthError
      ? `${target.name} asked you to sign in again.`
      : `Renewing access to ${target.name} failed.`;
    markNeedsAuth(ctx, connectionId, msg);
    return null;
  }
  const tokens = provider.data.tokens;
  if (!tokens?.access_token) { markNeedsAuth(ctx, connectionId, `${target.name} asked you to sign in again.`); return null; }
  saveCredentials(ctx, connectionId, {
    ...creds,
    clientInformation: creds.clientInformation,
    tokens,
    ...(provider.data.discoveryState ? { discoveryState: provider.data.discoveryState } : {}),
  });
  updateConnection(ctx, connectionId, { last_error: null });
  return tokens.access_token;
}

function refreshLocked(ctx: Ctx, connectionId: string, staleToken: string | null): Promise<string | null> {
  const running = refreshing.get(connectionId);
  if (running) return running;
  const p = doRefresh(ctx, connectionId, staleToken).finally(() => refreshing.delete(connectionId));
  refreshing.set(connectionId, p);
  return p;
}

/**
 * A usable credential for the connection: the pasted token, or an OAuth access token,
 * refreshed when it expires within 60 s. With `staleToken`, the caller saw that token
 * rejected (401): refresh unless someone already did. Returns null when the person has to
 * sign in again (the connection is then marked needs_auth).
 */
export async function accessToken(ctx: Ctx, connectionId: string, opts: { staleToken?: string } = {}): Promise<string | null> {
  const row = rowById(ctx, connectionId);
  if (!row) return null;
  const creds = loadCredentials(ctx, row);
  if (!creds) {
    if (row.auth_kind !== 'none') markNeedsAuth(ctx, connectionId, 'Sign in again to keep using this app.');
    return null;
  }
  if (creds.kind === 'token') {
    if (opts.staleToken !== undefined && opts.staleToken === creds.token) return null;
    return creds.token;
  }
  const t = creds.tokens;
  const forced = opts.staleToken !== undefined && opts.staleToken === t.access_token;
  if (!forced && opts.staleToken !== undefined && !nearExpiry(ctx, t)) return t.access_token; // already refreshed
  if (!forced && !nearExpiry(ctx, t)) return t.access_token;
  if (!t.refresh_token) {
    markNeedsAuth(ctx, connectionId, 'Sign in again to keep using this app.');
    return null;
  }
  return refreshLocked(ctx, connectionId, t.access_token);
}

/** Drops in-memory refresh locks (tests). */
export function resetRefreshLocks(): void { refreshing.clear(); }
