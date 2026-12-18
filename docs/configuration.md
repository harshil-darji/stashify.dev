# Configuration

[← Back to the README](../README.md)

All configuration is environment variables. The server reads a `.env` file from the working directory at start (set `ENV_FILE` to use another path); variables already set in the environment win. Empty values mean "use the default". Invalid values stop the server with a one-line explanation, and risky combinations print a warning at start.

## Server

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | API port. In production it also serves the app. |
| `HOST` | `127.0.0.1` (dev), `0.0.0.0` (prod) | Interface to bind. |
| `PUBLIC_URL` | `http://localhost:5173` (dev), `http://localhost:$PORT` (prod) | The address people open. Used in magic links, the Google redirect and share links. `https://` marks the session cookie `Secure` and turns on HSTS. |
| `DATA_DIR` | `./data` | Holds the SQLite database, uploaded images and the generated session secret. **Back it up.** |
| `DB_PATH` | `$DATA_DIR/app.sqlite` | Database file. |
| `SESSION_SECRET` | generated | If empty in production, a random secret is created once in `$DATA_DIR/.session-secret`. |
| `SESSION_DAYS` | `30` | Sliding sign-in lifetime. |
| `TRUST_PROXY` | `loopback` | Express "trust proxy". Behind a reverse proxy on another host, set the hop count (`1`), `true`, or a subnet, so rate limits see real client IPs. Setting it (to anything but `0`/`false`) also lets automatic sign-in read the visitor's address from `X-Forwarded-For`; unset, any forwarding header means "not home". |
| `MAX_UPLOAD_BYTES` | `8388608` | Largest image upload. |
| `WEB_DIST` | `web/dist` | Built client served in production. |
| `ENV_FILE` | `.env` | Which env file to read at start. |

`npm run dev` starts Vite on `WEB_PORT` (default `5173`), which proxies `/api` to `PORT`. Vite reads `PORT` and `WEB_PORT` from the shell environment, so set those two in your shell rather than in `.env` if you change them.

## Sign-in

Passwords and pairing codes always work; these add to them. See [Signing in](sign-in.md).

| Variable | Default | Meaning |
|---|---|---|
| `OWNER_SETUP_TOKEN` | – | When set, owner setup on a fresh install asks for this code. |
| `SIGN_IN_MODE` | – | `always`, `home` or `never`: when to ask for sign-in (see [Signing in](sign-in.md)). Overrides the owner's choice in Settings. |
| `SIGN_IN_TRUSTED_HOSTS` | – | Comma list of extra host names (`notes.example.org`) that may sign in automatically, besides `localhost`, private addresses, `.local`/`.lan`/`.home.arpa`/`.ts.net` names and `PUBLIC_URL`'s host. |
| `ALLOWED_ORIGINS` | – | Comma list of extra origins (`https://notes.example.org`) allowed to make changes. Requests whose `Origin` is neither `PUBLIC_URL`'s nor listed here get `403`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | – | Both set → "Continue with Google" appears, and the client can't be changed in Settings. Without them the owner can set one up in Settings. |
| `MAGIC_LINK_ENABLED` | on in dev | `1` enables email links in production. |
| `SMTP_HOST` | – | Sends email links through this SMTP server. Unset: links are written to the server log (`[magic-link] <email> <url>`). |
| `SMTP_PORT` | `587` (`465` with `SMTP_SECURE=1`) | SMTP port. |
| `SMTP_SECURE` | – | `1` for TLS from the first byte (SMTPS). Otherwise STARTTLS is required except on loopback. |
| `SMTP_USER`, `SMTP_PASS` | – | Optional AUTH PLAIN credentials. |
| `SMTP_FROM` | – | Sender, for example `Notebook <no-reply@example.com>`. Required with `SMTP_HOST`. |
| `SMTP_ALLOW_INSECURE` | – | `1` permits a cleartext connection to a non-loopback SMTP host. Not recommended: the email carries a sign-in link. |
| `ENABLE_DEV_LOGIN` | on in dev | `1` allows signing in as any email with no check. **Never on a public server.** |
| `GOOGLE_AUTH_URL`, `GOOGLE_TOKEN_URL` | Google's | Overrides, used by tests. |

## Connected apps

| Variable | Default | Meaning |
|---|---|---|
| `SEALING_KEY` | generated | Base64 of 32 bytes. The key that seals app tokens, app client secrets and the Google client secret. Empty: a key is created once in `$DATA_DIR/.sealing-key`. |
| `CONNECTORS_ALLOW_LOOPBACK` | – | `1` lets custom app servers use plain `http://` on loopback and private addresses. For development and tests; **never on a public server**. |
| `CONNECTORS_EXTRA_CATALOG` | – | Path to a JSON array of extra catalog entries (same shape as `server/connectors/catalog.ts`). They are treated as reviewed. Meant for tests and for trying a server locally. |

## AI

| Variable | Default | Meaning |
|---|---|---|
| `AI_PROVIDER` | `openai` if a key or base URL is set, else `none` | `openai` (any OpenAI-compatible API), `mock` (offline, deterministic) or `none`. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Endpoint root; the app calls `{base}/chat/completions`. |
| `OPENAI_API_KEY` | – | Server-wide key. Users may also save their own key in Settings, which overrides it for them. |
| `OPENAI_MODEL` | `gpt-4o-mini` | Chat model. |
| `OPENAI_VISION` | `1` | Send pasted images to the model. Set `0` for text-only models. |
| `AI_TIMEOUT_MS` | `60000` | Per-request timeout. |
| `AI_MONTHLY_LIMIT` | unlimited | Counted AI replies per user per calendar month. Silence and failures don't count. |
| `AI_DISABLED` | – | `1` switches all AI features off. Writing and saving keep working, and one calm notice explains it. |
| `AI_MOCK_DELAY_MS` | `0` | Latency for the mock provider. |
| `AI_CLI_TIMEOUT_MS` | `120000` | Per-request timeout when the owner's AI runs on a command-line tool (see [Use your AI subscription](ai-providers.md#use-your-ai-subscription)). |
| `CLAUDE_BIN`, `CODEX_BIN`, `GROK_BIN`, `GEMINI_BIN`, … | each tool's usual command | Where to find a command-line tool, if it isn't on the server's `PATH`. One variable per tool, named after it: see the table in [Use your AI subscription](ai-providers.md#use-your-ai-subscription). |
| `ACP_COMMAND`, `ACP_ARGS`, `ACP_NAME` | – | Another agent that speaks the Agent Client Protocol: its command, its arguments as a JSON array (for example `["acp"]`), and the name to show. |

## Web search and voice

| Variable | Default | Meaning |
|---|---|---|
| `SEARCH_PROVIDER` | `auto` | `auto`, `brave`, `searxng`, `wikipedia`, `mock` or `none` (`off` works too). Empty means `auto`, so web search works with no setup. With `none` the Web toggle is disabled with an explanation. See [Web search](#web-search) below. |
| `SEARXNG_URL` | – | Your SearXNG instance (JSON output must be enabled in its settings). |
| `BRAVE_API_KEY` | – | Brave Search API key. |
| `WIKIPEDIA_API_URL` | `https://en.wikipedia.org/w/api.php` | The MediaWiki API the keyless search asks. Point it at another language's Wikipedia (for example `https://de.wikipedia.org/w/api.php`). Tests point it at a local stub. |
| `SEARCH_TIMEOUT_MS` | `8000` | Per-request timeout for Brave, SearXNG and Wikipedia. |
| `SEARCH_CLI_TIMEOUT_MS` | `60000` | How long a search through the owner's command-line AI tool may take before Wikipedia answers instead. |
| `TTS_MODEL` | – | Server voice through `{OPENAI_BASE_URL}/audio/speech` (e.g. `tts-1`). Empty → the browser's built-in voices. |
| `TTS_VOICES` | `alloy,verse,sage,ember` | Voices offered in Settings when `TTS_MODEL` is set. |

### Web search

The Web toggle (per note, and per question in the side chat) works out of the box. With `SEARCH_PROVIDER` unset or `auto`, each search picks a source:

1. **The AI tool's own web search.** When the owner's AI engine is a command-line tool that can search the web itself (Claude Code or Codex, see [Use your AI subscription](ai-providers.md#use-your-ai-subscription)), Stashify runs one separate search turn through it. That turn may use the tool's web search and nothing else: Claude Code runs with `--tools WebSearch` and only its WebSearch ask is approved; Codex runs read-only with its shell tools off and `web_search="live"`. The tool returns the pages it found as JSON, and Stashify keeps them only if a search really ran. It uses your own subscription, like the rest of the tool's answers.
2. **Wikipedia, with no key.** For every other engine (an API key, a local model, a tool without web search), and whenever the tool's search fails, times out or finds nothing, Stashify asks the Wikipedia search API. It needs no account, but it **only searches Wikipedia articles**, not the wider web. Stashify sends a `Stashify/<version>` User-Agent, makes one request per question, and pauses for a minute (longer if Wikipedia asks) after a 429, 403 or server error.

For full web results from every engine, set `SEARCH_PROVIDER=brave` with `BRAVE_API_KEY`, or `SEARCH_PROVIDER=searxng` with `SEARXNG_URL`. An explicit provider always wins: the AI tool's search and Wikipedia are not used then. `SEARCH_PROVIDER=wikipedia` uses Wikipedia for everyone, and `none` turns web search off.

Search only runs for a question when the Web toggle is on; turning it on is always the writer's choice.

![The side chat with Web on, citing pages found by Claude Code's own web search](screenshots/web-search.png)

