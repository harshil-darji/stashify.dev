// The environment a command-line AI tool runs with: the server's own, minus Stashify's secrets.
// The tools need HOME, PATH and their own settings to find the owner's sign-in; they never need
// the session secret, the sealing key, OAuth client secrets, SMTP credentials or our API keys.

const SECRET_NAMES = new Set([
  'SEALING_KEY',
  'SESSION_SECRET',
  'OWNER_SETUP_TOKEN',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'BRAVE_API_KEY',
]);
const SECRET_PREFIXES = ['GOOGLE_', 'SMTP_'];

/** True for a variable that must never reach a command-line tool. */
export function isStashifySecret(name: string): boolean {
  const n = name.toUpperCase();
  return SECRET_NAMES.has(n) || SECRET_PREFIXES.some((p) => n.startsWith(p));
}

/** A copy of `env` without Stashify's own secrets. */
export function scrubEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || isStashifySecret(k)) continue;
    out[k] = v;
  }
  return out;
}
