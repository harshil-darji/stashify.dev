// OWNER: S01 server-core. Frozen shape (add fields only). Read env once; tests build their own.
import { join, resolve } from 'node:path';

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
  search: { provider: 'none' | 'searxng' | 'brave' | 'mock'; searxngUrl: string; braveKey: string };
  tts: { model: string | null; voices: string[] };
  maxUploadBytes: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const mode = (env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development') as Config['env'];
  const prod = mode === 'production';
  const dataDir = resolve(env.DATA_DIR ?? './data');
  const providerEnv = (env.AI_PROVIDER ?? (env.OPENAI_API_KEY || env.OPENAI_BASE_URL ? 'openai' : 'none')) as Config['ai']['provider'];
  const cfg: Config = {
    env: mode,
    port: Number(env.PORT ?? 8787),
    dataDir,
    dbPath: env.DB_PATH ?? join(dataDir, 'app.sqlite'),
    publicUrl: (env.PUBLIC_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
    sessionSecret: env.SESSION_SECRET ?? (prod ? '' : 'dev-secret-not-for-production'),
    sessionDays: Number(env.SESSION_DAYS ?? 30),
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          // Overridable so tests can point at a fake Google.
          authUrl: env.GOOGLE_AUTH_URL ?? 'https://accounts.google.com/o/oauth2/v2/auth',
          tokenUrl: env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token',
        }
      : null,
    devLogin: !prod || env.ENABLE_DEV_LOGIN === '1',
    magicLink: !prod || env.MAGIC_LINK_ENABLED === '1',
    exposeMagicLink: !prod,
    ai: {
      provider: ['openai', 'mock', 'none'].includes(providerEnv) ? providerEnv : 'none',
      baseUrl: (env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
      apiKey: env.OPENAI_API_KEY ?? '',
      model: env.OPENAI_MODEL ?? 'gpt-4o-mini',
      vision: env.OPENAI_VISION !== '0',
      disabled: env.AI_DISABLED === '1',
      monthlyLimit: env.AI_MONTHLY_LIMIT ? Number(env.AI_MONTHLY_LIMIT) : null,
      timeoutMs: Number(env.AI_TIMEOUT_MS ?? 60000),
      mockDelayMs: Number(env.AI_MOCK_DELAY_MS ?? 0),
    },
    search: {
      provider: (env.SEARCH_PROVIDER as Config['search']['provider']) || 'none',
      searxngUrl: env.SEARXNG_URL ?? '',
      braveKey: env.BRAVE_API_KEY ?? '',
    },
    tts: {
      model: env.TTS_MODEL || null,
      voices: (env.TTS_VOICES ?? 'alloy,verse,sage,ember').split(',').map((s) => s.trim()).filter(Boolean),
    },
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES ?? 8 * 1024 * 1024),
    ...overrides,
  };
  if (prod && !cfg.sessionSecret) throw new Error('SESSION_SECRET is required in production');
  return cfg;
}
