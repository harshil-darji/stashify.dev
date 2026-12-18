// OWNER: S01 server-core. Frozen shape (add fields only). Read env once; tests build their own.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SignInMode } from '../shared/auth';
import { hostnameOf } from './auth/home';
import { acpEnvFrom, binsFromEnv } from './ai/provider/cli/engines';
import { WIKIPEDIA_DEFAULT_API_URL } from './search/wikipedia';

export interface Config {
  env: 'development' | 'production' | 'test';
  port: number;
  dataDir: string;
  dbPath: string;
  publicUrl: string;
  sessionSecret: string;
  sessionDays: number;
  google: { clientId: string; clientSecret: string; authUrl: string; tokenUrl: string } | null;
  devLogin: boolean;
  magicLink: boolean;
  /** Return the magic link in the API response (dev/test only). */
  exposeMagicLink: boolean;
  ai: {
    provider: 'openai' | 'mock' | 'none';
    baseUrl: string;
    apiKey: string;
    model: string;
    vision: boolean;
    disabled: boolean;
    monthlyLimit: number | null;
    timeoutMs: number;
    /** Mock provider artificial latency (ms), so e2e can observe in-flight states. */
    mockDelayMs: number;
  };
  search: {
    /**
     * SEARCH_PROVIDER. 'auto' (the default, when unset or empty): the owner's command-line AI
     * tool searches when it has its own web search (Claude Code, Codex), else Wikipedia.
     * 'off' reads as 'none'.
     */
    provider: 'auto' | 'none' | 'searxng' | 'brave' | 'wikipedia' | 'mock';
    searxngUrl: string;
    braveKey: string;
    /** WIKIPEDIA_API_URL: the MediaWiki api.php the keyless search uses (English Wikipedia by default). */
    wikipediaUrl?: string;
    /** SEARCH_CLI_TIMEOUT_MS: how long a search turn through a command-line AI tool may take. */
    cliTimeoutMs?: number;
  };
  tts: { model: string | null; voices: string[] };
  maxUploadBytes: number;
  /** Interface the HTTP server binds to (HOST). Default 127.0.0.1 in development, 0.0.0.0 in production. */
  host: string;
  /** Express "trust proxy" setting (TRUST_PROXY). Default 'loopback'. Set it when behind a reverse proxy so client IPs (rate limits) are right. */
  trustProxy: boolean | number | string;
  /** Directory of the built client served in production (WEB_DIST). Default <repo>/web/dist. */
  webDist: string;
  /** OWNER_SETUP_TOKEN: when set, owner setup on a fresh install must present it. */
  ownerSetupToken?: string | null;
  /** ALLOWED_ORIGINS (comma list): extra origins allowed on state-changing /api requests. */
  allowedOrigins?: string[];
  /** Google OAuth endpoints (GOOGLE_AUTH_URL/GOOGLE_TOKEN_URL), always computed, used for a client set in Settings. */
  googleEndpoints?: { authUrl: string; tokenUrl: string };
  /** CONNECTORS_ALLOW_LOOPBACK, CONNECTORS_EXTRA_CATALOG. */
  connectors?: { allowLoopback: boolean; extraCatalogPath: string | null };
  /** SEALING_KEY: base64 of 32 bytes; overrides DATA_DIR/.sealing-key. */
  sealingKey?: string | null;
  /**
   * Automatic sign-in (server/auth/autoSignIn.ts). Missing means: no override, trust no proxy
   * headers, no extra hosts.
   *   mode: SIGN_IN_MODE, wins over the owner's stored choice; null when unset.
   *   trustProxyHeaders: TRUST_PROXY is set (and not off), so X-Forwarded-For / Forwarded name the client.
   *   trustedHosts: SIGN_IN_TRUSTED_HOSTS, hostnames besides PUBLIC_URL's that may sign in automatically.
   */
  signIn?: { mode: SignInMode | null; trustProxyHeaders: boolean; trustedHosts: string[] };
  /**
   * The owner's own command-line AI tools: AI_CLI_TIMEOUT_MS, a command override per tool
   * (CLAUDE_BIN, CODEX_BIN, GROK_BIN, GEMINI_BIN, PI_BIN...) and the custom ACP agent
   * (ACP_COMMAND, ACP_ARGS, ACP_NAME).
   */
  aiCli?: { timeoutMs: number; bins: Record<string, string>; acpEnv: Record<string, string> };
}

/** Thrown for invalid configuration; the message is safe to print. */
export class ConfigError extends Error {}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Treat unset and empty (`KEY=` in a .env file) the same. */
function str(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const v = env[key];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number, min = 0): number {
  const v = str(env, key);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min) {
    throw new ConfigError(`${key} must be a whole number${min > 0 ? ` of at least ${min}` : ''} (got "${v}").`);
  }
  return n;
}

function flag(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const v = str(env, key);
  if (v === undefined) return fallback;
  return !/^(0|false|no|off)$/i.test(v);
}

function oneOf<T extends string>(env: NodeJS.ProcessEnv, key: string, allowed: readonly T[], fallback: T): T {
  const v = str(env, key)?.toLowerCase();
  if (v === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new ConfigError(`${key} must be one of ${allowed.join(', ')} (got "${v}").`);
  }
  return v as T;
}

function parseTrustProxy(v: string | undefined): Config['trustProxy'] {
  if (v === undefined) return 'loopback';
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^(false|no|off)$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return Number(v); // number of hops to trust
  return v; // subnet list / named ranges, as Express accepts
}

/** ALLOWED_ORIGINS: comma list of origins (scheme://host[:port]); each is normalized through URL. */
function parseOrigins(v: string | undefined): string[] {
  if (v === undefined) return [];
  const out: string[] = [];
  for (const raw of v.split(',').map((s) => s.trim()).filter(Boolean)) {
    let origin: string;
    try {
      origin = new URL(raw).origin;
    } catch {
      throw new ConfigError(`ALLOWED_ORIGINS entries must be origins like https://example.com (got "${raw}").`);
    }
    if (origin === 'null' || !/^https?:/.test(origin)) {
      throw new ConfigError(`ALLOWED_ORIGINS entries must start with http:// or https:// (got "${raw}").`);
    }
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

/** SIGN_IN_TRUSTED_HOSTS: comma list of hostnames (a port is ignored), lower-cased. */
function parseTrustedHosts(v: string | undefined): string[] {
  if (v === undefined) return [];
  const out: string[] = [];
  for (const raw of v.split(',').map((s) => s.trim()).filter(Boolean)) {
    const host = hostnameOf(raw);
    if (!host) throw new ConfigError(`SIGN_IN_TRUSTED_HOSTS entries must be host names like notes.example.org (got "${raw}").`);
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

/** SEARCH_PROVIDER: 'auto' when unset or empty; 'off' is another word for 'none'. */
function searchProvider(env: NodeJS.ProcessEnv): Config['search']['provider'] {
  const v = oneOf(env, 'SEARCH_PROVIDER', ['auto', 'none', 'off', 'searxng', 'brave', 'wikipedia', 'mock'] as const, 'auto');
  return v === 'off' ? 'none' : v;
}

/** WIKIPEDIA_API_URL: an http(s) MediaWiki api.php address; English Wikipedia when unset. */
function wikipediaApiUrl(v: string | undefined): string {
  if (v === undefined) return WIKIPEDIA_DEFAULT_API_URL;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`WIKIPEDIA_API_URL must be a URL like ${WIKIPEDIA_DEFAULT_API_URL} (got "${v}").`);
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) {
    throw new ConfigError(`WIKIPEDIA_API_URL must start with http:// or https:// (got "${v}").`);
  }
  return u.href;
}

/** TRUST_PROXY counts as set unless it is empty, 0 or an "off" word. */
function trustsProxyHeaders(v: string | undefined): boolean {
  return v !== undefined && !/^(0|false|no|off)$/i.test(v);
}

/**
 * Production needs a stable secret. If SESSION_SECRET is not set, one is generated once and
 * kept in DATA_DIR/.session-secret (mode 0600) so restarts keep working without setup.
 */
function persistentSecret(dataDir: string): string {
  const file = join(dataDir, '.session-secret');
  if (existsSync(file)) {
    const s = readFileSync(file, 'utf8').trim();
    if (s.length >= 32) return s;
  }
  mkdirSync(dataDir, { recursive: true });
  const s = randomBytes(32).toString('base64url');
  writeFileSync(file, s + '\n', { mode: 0o600 });
  return s;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const mode = (env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development') as Config['env'];
  const prod = mode === 'production';
  const dataDir = resolve(str(env, 'DATA_DIR') ?? './data');
  const port = int(env, 'PORT', 8787);
  if (port > 65535) throw new ConfigError(`PORT must be at most 65535 (got ${port}).`);

  const apiKey = str(env, 'OPENAI_API_KEY') ?? '';
  const baseUrlEnv = str(env, 'OPENAI_BASE_URL');
  const provider = oneOf(env, 'AI_PROVIDER', ['openai', 'mock', 'none'] as const, apiKey || baseUrlEnv ? 'openai' : 'none');

  const publicUrl = (str(env, 'PUBLIC_URL') ?? (prod ? `http://localhost:${port}` : 'http://localhost:5173')).replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(publicUrl)) throw new ConfigError(`PUBLIC_URL must start with http:// or https:// (got "${publicUrl}").`);

  const googleEndpoints = {
    // Overridable so tests can point at a fake Google.
    authUrl: str(env, 'GOOGLE_AUTH_URL') ?? 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: str(env, 'GOOGLE_TOKEN_URL') ?? 'https://oauth2.googleapis.com/token',
  };
  const extraCatalog = str(env, 'CONNECTORS_EXTRA_CATALOG');
  const googleId = str(env, 'GOOGLE_CLIENT_ID');
  const googleSecret = str(env, 'GOOGLE_CLIENT_SECRET');
  const monthlyLimit = str(env, 'AI_MONTHLY_LIMIT') === undefined ? null : int(env, 'AI_MONTHLY_LIMIT', 0);

  const cfg: Config = {
    env: mode,
    port,
    dataDir,
    dbPath: str(env, 'DB_PATH') ?? join(dataDir, 'app.sqlite'),
    publicUrl,
    sessionSecret: str(env, 'SESSION_SECRET') ?? (prod ? '' : 'dev-secret-not-for-production'),
    sessionDays: int(env, 'SESSION_DAYS', 30, 1),
    google: googleId && googleSecret
      ? {
          clientId: googleId,
          clientSecret: googleSecret,
          ...googleEndpoints,
        }
      : null,
    devLogin: !prod || flag(env, 'ENABLE_DEV_LOGIN', false),
    magicLink: !prod || flag(env, 'MAGIC_LINK_ENABLED', false),
    exposeMagicLink: !prod,
    ai: {
      provider,
      baseUrl: (baseUrlEnv ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey,
      model: str(env, 'OPENAI_MODEL') ?? 'gpt-4o-mini',
      vision: flag(env, 'OPENAI_VISION', true),
      disabled: flag(env, 'AI_DISABLED', false),
      monthlyLimit,
      timeoutMs: int(env, 'AI_TIMEOUT_MS', 60000, 1),
      mockDelayMs: int(env, 'AI_MOCK_DELAY_MS', 0),
    },
    search: {
      provider: searchProvider(env),
      searxngUrl: (str(env, 'SEARXNG_URL') ?? '').replace(/\/+$/, ''),
      braveKey: str(env, 'BRAVE_API_KEY') ?? '',
      wikipediaUrl: wikipediaApiUrl(str(env, 'WIKIPEDIA_API_URL')),
      cliTimeoutMs: int(env, 'SEARCH_CLI_TIMEOUT_MS', 60000, 1),
    },
    tts: {
      model: str(env, 'TTS_MODEL') ?? null,
      voices: (str(env, 'TTS_VOICES') ?? 'alloy,verse,sage,ember').split(',').map((s) => s.trim()).filter(Boolean),
    },
    maxUploadBytes: int(env, 'MAX_UPLOAD_BYTES', 8 * 1024 * 1024, 1),
    host: str(env, 'HOST') ?? (prod ? '0.0.0.0' : '127.0.0.1'),
    trustProxy: parseTrustProxy(str(env, 'TRUST_PROXY')),
    webDist: resolve(str(env, 'WEB_DIST') ?? join(repoRoot, 'web', 'dist')),
    ownerSetupToken: str(env, 'OWNER_SETUP_TOKEN') ?? null,
    allowedOrigins: parseOrigins(str(env, 'ALLOWED_ORIGINS')),
    googleEndpoints,
    connectors: {
      allowLoopback: flag(env, 'CONNECTORS_ALLOW_LOOPBACK', false),
      extraCatalogPath: extraCatalog ? resolve(extraCatalog) : null,
    },
    sealingKey: str(env, 'SEALING_KEY') ?? null,
    signIn: {
      mode: str(env, 'SIGN_IN_MODE') === undefined ? null : oneOf(env, 'SIGN_IN_MODE', ['always', 'home', 'never'] as const, 'always'),
      trustProxyHeaders: trustsProxyHeaders(str(env, 'TRUST_PROXY')),
      trustedHosts: parseTrustedHosts(str(env, 'SIGN_IN_TRUSTED_HOSTS')),
    },
    aiCli: {
      timeoutMs: int(env, 'AI_CLI_TIMEOUT_MS', 120000, 1),
      bins: binsFromEnv(env),
      acpEnv: acpEnvFrom(env),
    },
    ...overrides,
  };
  if (prod && !cfg.sessionSecret) cfg.sessionSecret = persistentSecret(cfg.dataDir);
  return cfg;
}

/** Human-readable warnings about a config that runs but is probably not what the operator wants. */
export function configWarnings(c: Config): string[] {
  const out: string[] = [];
  if (c.env === 'production') {
    if (!c.google && !c.magicLink && !c.devLogin) {
      out.push('No sign-in method other than passwords is enabled: the first visitor creates the owner account. Set OWNER_SETUP_TOKEN to require a setup code.');
    }
    if (c.connectors?.extraCatalogPath) {
      out.push(`CONNECTORS_EXTRA_CATALOG adds connector entries from ${c.connectors.extraCatalogPath}, treated as reviewed (their read tools run without asking). It is meant for testing; leave it unset in production.`);
    }
    if (c.connectors?.allowLoopback) {
      out.push('CONNECTORS_ALLOW_LOOPBACK=1 lets custom app servers point at loopback and private addresses. Never use it on a public server.');
    }
    if (c.devLogin) out.push('ENABLE_DEV_LOGIN=1 lets anyone sign in as any email. Never use it on a public server.');
    if (c.signIn?.mode === 'never') {
      out.push('SIGN_IN_MODE=never signs in everyone who can open this address as the owner. Use it only where nobody else can reach the server.');
    }
    if (!c.publicUrl.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(c.publicUrl)) {
      out.push(`PUBLIC_URL is ${c.publicUrl}. Use https:// on a public server so session cookies are marked Secure.`);
    }
  }
  if (c.ai.provider === 'openai' && !c.ai.apiKey && /api\.openai\.com/.test(c.ai.baseUrl)) {
    out.push('AI_PROVIDER=openai but OPENAI_API_KEY is empty. Margin notes stay off until a key is set (users can also add their own in Settings).');
  }
  if (c.ai.provider === 'none') out.push('No AI provider is configured. Writing works; margin notes are off. See README "AI providers".');
  if (c.search.provider === 'searxng' && !c.search.searxngUrl) out.push('SEARCH_PROVIDER=searxng needs SEARXNG_URL.');
  if (c.search.provider === 'brave' && !c.search.braveKey) out.push('SEARCH_PROVIDER=brave needs BRAVE_API_KEY.');
  return out;
}
