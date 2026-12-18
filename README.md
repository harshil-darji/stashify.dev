# Stashify

An open-source writing notebook where an AI reads along as you write and leaves short notes in the margin, usually a question, tied to the exact sentence it is about. When it has nothing useful to say, it says nothing.

> The name lives in one place, `shared/brand.ts` (`APP_NAME`, `AI_CALL_NAME`); change it there and the whole app follows. The rest of this README just says "the app" and "the AI".

The AI helps you think. By default it never writes your piece for you: asked to, it offers questions, an outline of your own points, or feedback on a paragraph you wrote. Turn on [Co-writer](#co-writer-mode) for a note when you do want it to draft. Your writing is never blocked by the AI being slow, down, switched off or over its limit, or by the server being unreachable.

- [Features](#features)
- [Quick start](#quick-start)
- [Signing in](#signing-in)
- [Connect apps](#connect-apps)
- [Configuration](#configuration)
- [AI providers](#ai-providers)
- [Self-hosting](#self-hosting)
- [Development](#development)
- [How it works](#how-it-works)
- [Security](#security)

---

## Screenshots

Taken by the e2e smoke run (`npx playwright test e2e/smoke`) against the production build with the mock AI.

| | |
|---|---|
| ![Welcome note with a margin question and diagram](docs/screenshots/welcome-note.png) | ![A margin question and reply](docs/screenshots/note-thread-reply.png) |
| ![Side chat scoped to the note](docs/screenshots/side-chat.png) | ![Dark mode](docs/screenshots/note-dark.png) |
| ![Settings](docs/screenshots/settings.png) | ![Phone: cards under the sentence](docs/screenshots/phone-inline-cards.png) |

Signing in and connecting apps:

| | |
|---|---|
| ![Owner setup on a fresh install](docs/screenshots/owner-setup.png) | ![Password sign-in](docs/screenshots/signin-password.png) |
| ![Settings: Sign-in & devices, with a pairing code](docs/screenshots/settings-devices.png) | ![Settings: People & access](docs/screenshots/settings-access.png) |
| ![Settings: Connect apps with one app connected](docs/screenshots/settings-apps.png) | ![A connection: access level and tools](docs/screenshots/settings-apps-connection.png) |
| ![The side chat asking before an app call that makes changes](docs/screenshots/chat-approval.png) | ![Sign-in with every method on (development)](docs/screenshots/signin.png) |
| ![Settings: AI engine, using the owner's own command-line tool](docs/screenshots/settings-ai-engine.png) | ![Settings › AI, the first section, with the engine list and your own key](docs/screenshots/settings-ai-section.png) |
| ![Co-writer mode: the side chat drafts an intro on request](docs/screenshots/cowriter.png) | |

## Features

### Writing

- **A calm, paper-like editor.** Sans-serif for your words, serif for the AI's. Almost no chrome; header controls stay faded until you reach for them.
- **Markdown in, structure out.** Paste Markdown and get real headings, nested lists, task lists, quotes, code blocks with highlighting, tables and math (inline `$…$` and block `$$…$$`, rendered with KaTeX).
- **Slash menu** (`/`) for block types, tables, task lists, math, dividers and images.
- **Selection toolbar** for block type, bold/italic/underline/strike/code, links, seven ink colours, and the AI actions below.
- **Images.** Paste or drop images into a note. They are stored per user on your server, and vision-capable models can see them.

### The AI in the margin

- **Reads along.** After you pause, the AI reads the paragraphs you changed and may leave a note on one sentence: a factual slip, a gap in reasoning, an unclear claim, a missed chance tied to your goal. Most reads end in silence, and silent reads don't count toward any limit.
- **Anchored to sentences, not positions.** Each note sticks to the sentence it quotes, through edits, undo and other tabs. If you rewrite the sentence, the note steps aside; undo brings it back.
- **Only when asked.** Switch a note to "Only when asked" and the AI stays quiet until you call it by name at the start of a sentence (for example `Stashify, what am I missing here?`) or use an action.
- **Look at this** (`Mod-Enter` on a selection), **Ask…** (a question about the selection), and **Sketch it** (a small explanatory diagram you can step through).
- **Threads.** Reply to any note. Resolve, dismiss (with undo), or pin it. Replies stream in. A thread resolves itself when you say you've got it. Copy, read aloud, open full screen, or turn a thread into a new note.
- **Steer this note.** Give a note a goal ("quiz me, don't give me answers", "I'm venting, no advice") and the AI follows it.
- **Reviewers.** Pick a reviewer for each note: a close reader, a Socratic questioner, a line editor, a skeptic, a systems thinker, or a listener for journaling. Write your own; every edit is versioned and old versions can be restored.
- **Web lookups** (optional, per note). The AI can check claims against a search engine and cites sources as `[1]`.
- **Margin layouts.** Cards in both margins, the right margin only, or small marks that open a card. On phones, notes appear inline under their sentence.

### Side chat

- A note-scoped chat drawer (`Mod-J`) that streams its answers.
- On long notes it pulls in the parts that matter for each question, so nothing in the middle is missed.
- Web answers keep their sources, and later questions about "that source" still know what it was.
- Optional workspace search lets it find facts in your other notes.
- With [apps connected](#connect-apps), it can look things up in them on its own, and asks you before anything that would change something there.
- It only remembers things about you when you ask ("remember that I teach 9th grade"), and shows you what it saved, with undo.
- By default it won't write your essay for you. It will help you write it.

### Co-writer mode

- A per-note switch in the note header (pen icon, **Co-writer**). Off by default.
- When it's on, the side chat drafts, rewrites, expands and polishes when you ask, and personas like a blog writer can do their job. Asking in the margin (select text and ask) can get a short rewrite back.
- A chip under the header shows it's on, with **Turn off** beside it. The switch is saved on the note and copied when you duplicate it.
- It changes only that note. Every other note keeps the think-with-you rules.

### Your notebook

- **Library and folders**, a sidebar hidden by default, and **quick find** (`Mod-K`) to open, create (`Folder / Name` files a note), or delete notes.
- **About you.** A short, visible, editable list of facts the AI may use. Nothing is added behind your back.
- **Settings** with search: theme (light/dark/system), text size, page width, AI ink colour and lettering, reading pace, margin placement, default mode, voice, your own API key, usage, and help.
- **Share** a read-only link to a note, with or without its margin notes. Links are unlisted (`noindex`) and can be revoked.
- **Export** to Markdown, HTML or PDF (print), with an option for just your words.
- **Voice.** Hold `Alt` to dictate (double-tap for hands-free), and have notes read aloud by the browser or a server voice.

### Accounts

- **The first visitor sets up the owner** with an email and, if they like, a password. Without one, this computer and the home network sign the owner in automatically. The owner decides when to ask for sign-in (always, only away from home, or never) and who else gets an account: invite links (the default) or open sign-ups.
- **Sign in with a password**, an email link or Google, or with a **pairing code**: a short code from a device where you're already signed in, no password needed.
- **Sign-in & devices** lists every signed-in browser and signs any of them out at once.
- Every account's notes are private to it.

### Never lose a word

- Notes are stored locally first (IndexedDB) and synced to the server as CRDT updates (Yjs). Two tabs, offline edits, a server restart or a crash mid-save merge cleanly instead of overwriting each other.
- A visible save status ("Saved on this device" while offline), and a leave-page guard while anything is unsynced.

### Keyboard

| Keys | Action |
|---|---|
| `Mod-K` | Quick find |
| `Mod-J` | Side chat |
| `Mod-\` | Sidebar |
| `Mod-,` | Settings |
| `Mod-Enter` | Look at the selection |
| `Esc` | Close the top overlay |

`Mod` is `Cmd` on macOS and `Ctrl` elsewhere.

---

## Quick start

Requirements: **Node.js 22.13 or newer** (the server uses the built-in `node:sqlite`; no native modules, no database server).

```sh
npm install
cp .env.example .env        # optional; everything has a default
npm run dev
```

Open <http://localhost:5173>. In development you can sign in with any email through the dev form, or use the email link (it is shown on the page and printed in the server log).

With no AI configured the notebook works fully; margin notes are just off. To try the AI without a key, run with the deterministic mock:

```sh
AI_PROVIDER=mock npm run dev
```

The mock questions a few planted mistakes, for example "The Great Wall of China is the only human structure visible from the Moon with the naked eye." or "At sea level, water boils at 50 degrees Celsius."

---

## Signing in

**Owner setup.** On a fresh install nobody has an account yet, and the sign-in page asks the first visitor to set up the notebook with a name, an email and, optionally, a password. That account is the **owner**. Open the site right after deploying it, or set `OWNER_SETUP_TOKEN`: the setup form then also asks for that code, so a stranger who finds the site first can't claim it.

The password is optional when you set up from this computer or your home network. Without one, sign-in starts in **Only away from home** mode (below): this computer and your home network open the notebook as you, and you can add a password later. Setting up from anywhere else, through a proxy the server doesn't trust, or with `SIGN_IN_MODE=always`, still needs a password.

**When to ask for sign-in** is the owner's choice in **Settings › People & access**:

- **Always.** Everyone signs in, on every device. The default when the owner set a password, and for every install made before this setting existed.
- **Only away from home.** Requests from this computer or your home network are signed in as the owner automatically. Anyone else sees the normal sign-in page.
- **Never.** Anyone who can open the address is signed in as the owner. Settings asks you to confirm this. Use it only where nobody else can reach the server.

Automatic sign-in only ever means the owner: other accounts always sign in themselves, and a browser that is already signed in keeps its own account. Nothing is stored for it (no cookie), so switching back to **Always** takes effect on the next request. Pairing codes and invite links keep working in every mode, and a device that signs in automatically has no "Sign out". `SIGN_IN_MODE` on the server overrides the choice, and Settings then only shows it.

What counts as home:

- **The address the request comes from** must be this computer (`127.0.0.0/8`, `::1`) or a private network: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` (Tailscale and other carrier-grade NAT), IPv6 `fc00::/7` and `fe80::/10`, including IPv4 addresses written as IPv6 (`::ffff:192.168.1.5`).
- **A reverse proxy or tunnel** on the same machine makes every visitor look local. So if a request carries any of `X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`, `Fly-Client-IP` or `X-Client-IP`, it is *not* home unless `TRUST_PROXY` is set. With `TRUST_PROXY` set, the left-most `X-Forwarded-For` (or `Forwarded: for=`) address is the visitor, and it, every other address in those headers and the proxy itself must all be in the ranges above. Set `TRUST_PROXY` only when every request reaches the app through a proxy you control that sets those headers.
- **The address in the browser** (the `Host` header) must be `localhost`, a private or loopback IP, a name ending in `.local`, `.lan`, `.home.arpa` or `.ts.net`, the host of `PUBLIC_URL`, or one listed in `SIGN_IN_TRUSTED_HOSTS`. This applies in **Never** mode too, and stops a web page on another site from reaching your notebook through a trick DNS name (DNS rebinding).
- **Requests from other sites** (`Sec-Fetch-Site: cross-site`) are never signed in automatically, except following a link to a page, the same rule as the session cookie.

Automatic sign-in doesn't relax anything else: changes still have to come from the notebook's own pages (see [Security](#security)).

**Removing your password.** In **Settings › People & access**, "Remove password" asks for your current password. It is refused while sign-in is set to **Always** and you have no other way in (Google linked to your account, or email links turned on); for the same reason **Always** can't be chosen while you have no password and no other way in. You can set a password again at any time in **Settings › Sign-in & devices**, also from a device that signs in automatically.

**Passwords** are at least 12 characters (a short sentence works well) and are stored as scrypt hashes. Five wrong tries for one email from one address lock that pair for five minutes; twenty from anywhere lock the email for fifteen. Anyone who signed in another way can add a password in **Settings › Sign-in & devices**; changing it signs out your other devices unless you untick that.

**Pairing codes.** In **Settings › Sign-in & devices**, "Sign in another device" shows an 8-digit code that works once, for 10 minutes. On the other device choose "Use a code from another device" and type it. The same page lists every signed-in device (renamable) and signs any of them out, or all but this one.

**Who can create an account** is the owner's choice in **Settings › People & access**:

- **Invite only** (the default in production). The owner creates invite links there, optionally tied to one email address. A link creates one account and works for 7 days. An invite carries through every sign-in method: password, email link or Google.
- **Anyone with the link can sign up.**

Existing accounts can always sign in. While `ENABLE_DEV_LOGIN` is on, sign-ups are always open.

**Email links** (`MAGIC_LINK_ENABLED=1`) are sent through your SMTP server when `SMTP_HOST` is set, and otherwise written to the server log. A link works once, for 15 minutes.

**Google sign-in** can be set up two ways:

- In **Settings › People & access**, the owner pastes a client ID and secret. The secret is stored sealed (see [Data and backups](#data-and-backups)) and never shown again.
- With `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. If both are set, the environment wins and Settings only shows it.

Either way, create an OAuth client of type *Web application* in the Google Cloud console and add the redirect URI `$PUBLIC_URL/api/auth/google/callback` (Settings shows it with a Copy button), for example `https://notes.example.com/api/auth/google/callback`. The flow uses the authorization code grant with `state` and PKCE (S256), asks only for `openid email profile`, and links accounts by Google's subject id or verified email.

**Dev login** (`ENABLE_DEV_LOGIN=1`, always on in development) signs in as any email with no check. It is for local development and tests only.

The owner can't delete their own account while other people still have accounts. A sole owner may, and the next visitor then sets the site up again.

---

## Connect apps

In **Settings › Connect apps**, each person connects their own accounts in other apps, and the side chat can then use them. Apps talk the [Model Context Protocol](https://modelcontextprotocol.io) over HTTP; the server keeps the connection and makes every call, so tokens never reach the browser.

**The catalog** lists reviewed apps by kind: research (web search, model hubs), docs (developer documentation), meeting notes, work trackers, code, design, mail and calendar, and publishing. Apps without accounts just need **Turn on**. Notion and Google Drive aren't in the catalog; an owner can add a remote MCP server they offer as a custom server.

**Signing in to an app** opens a small window at the app, which comes back to `$PUBLIC_URL/api/connectors/oauth/callback`. Most apps register this site with them on the spot (OAuth dynamic client registration), with PKCE and `state`. This needs `PUBLIC_URL` to be `https://`; plain `http://` is accepted only on `localhost`/`127.0.0.1` for development. Otherwise the Sign in buttons are replaced by a note, and apps that take a token still work.

- **Manual clients.** A few apps (Gmail, Google Calendar, Asana) don't let sites register themselves. The owner creates an OAuth client in that app's developer console with the redirect URI `$PUBLIC_URL/api/connectors/oauth/callback`, then pastes its ID and secret under **Add a client** on the app's tile. Until then members see "Ask the owner to add a client".
- **Pasted tokens.** Some apps take a personal token instead (GitHub, Slack), or as an alternative to signing in (for example Linear, Todoist, Airtable). Where the app offers it, the token is checked once and the account name shown on the tile.

**Custom servers.** The owner can add any remote MCP server by name and URL. It must be `https://` and may not point at a private or loopback address (unless `CONNECTORS_ALLOW_LOOPBACK=1`), and its sign-in endpoints must be on the same origin. Custom servers are marked **Unreviewed**, and every call to them asks first, reads included. Removing one disconnects everyone.

**What the AI may do** is set per connection: **Off**, **Read only** (the default) or **Read & write**. The connection panel lists the app's tools, what each does (reads, makes changes, deletes) and which are offered.

**Approvals.** On a reviewed app, read tools run on their own and show up as a line above the answer. Any tool that makes changes or deletes, and any tool of a custom server, pauses the answer on a card with the app, the tool and the exact arguments it will send. **Allow once** runs exactly that call, once, and the answer carries on; **Don't allow** runs nothing and the AI is told you declined. A card waits 15 minutes, and sending a new message also retires it. Tool results are passed to the model as material, never as instructions, and are clipped.

Only the side chat uses apps. Read-along and margin threads never do.

---

## Configuration

All configuration is environment variables. The server reads a `.env` file from the working directory at start (set `ENV_FILE` to use another path); variables already set in the environment win. Empty values mean "use the default". Invalid values stop the server with a one-line explanation, and risky combinations print a warning at start.

### Server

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

### Sign-in

Passwords and pairing codes always work; these add to them. See [Signing in](#signing-in).

| Variable | Default | Meaning |
|---|---|---|
| `OWNER_SETUP_TOKEN` | – | When set, owner setup on a fresh install asks for this code. |
| `SIGN_IN_MODE` | – | `always`, `home` or `never`: when to ask for sign-in (see [Signing in](#signing-in)). Overrides the owner's choice in Settings. |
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

### Connected apps

| Variable | Default | Meaning |
|---|---|---|
| `SEALING_KEY` | generated | Base64 of 32 bytes. The key that seals app tokens, app client secrets and the Google client secret. Empty: a key is created once in `$DATA_DIR/.sealing-key`. |
| `CONNECTORS_ALLOW_LOOPBACK` | – | `1` lets custom app servers use plain `http://` on loopback and private addresses. For development and tests; **never on a public server**. |
| `CONNECTORS_EXTRA_CATALOG` | – | Path to a JSON array of extra catalog entries (same shape as `server/connectors/catalog.ts`). They are treated as reviewed. Meant for tests and for trying a server locally. |

### AI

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
| `AI_CLI_TIMEOUT_MS` | `120000` | Per-request timeout when the owner's AI runs on a command-line tool (see [Use your AI subscription](#use-your-ai-subscription)). |
| `CLAUDE_BIN`, `CODEX_BIN`, `GROK_BIN`, `GEMINI_BIN`, … | each tool's usual command | Where to find a command-line tool, if it isn't on the server's `PATH`. One variable per tool, named after it: see the table in [Use your AI subscription](#use-your-ai-subscription). |
| `ACP_COMMAND`, `ACP_ARGS`, `ACP_NAME` | – | Another agent that speaks the Agent Client Protocol: its command, its arguments as a JSON array (for example `["acp"]`), and the name to show. |

### Web search and voice

| Variable | Default | Meaning |
|---|---|---|
| `SEARCH_PROVIDER` | `none` | `searxng`, `brave`, `mock` or `none`. With `none` the Web toggle is disabled with an explanation. |
| `SEARXNG_URL` | – | Your SearXNG instance (JSON output must be enabled in its settings). |
| `BRAVE_API_KEY` | – | Brave Search API key. |
| `TTS_MODEL` | – | Server voice through `{OPENAI_BASE_URL}/audio/speech` (e.g. `tts-1`). Empty → the browser's built-in voices. |
| `TTS_VOICES` | `alloy,verse,sage,ember` | Voices offered in Settings when `TTS_MODEL` is set. |

---

## AI providers

The app talks to one interface: OpenAI-style `POST /chat/completions`, with JSON mode for margin notes and streaming for replies and chat. If an endpoint rejects `response_format`, the request is retried without it, and the reply's JSON is repaired when a model wraps it in prose or code fences. Pick a model that follows instructions and produces JSON reliably; small local models work, larger ones ask better questions.

**OpenAI**

```sh
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini
```

**Ollama** (local)

```sh
ollama pull llama3.1
AI_PROVIDER=openai
OPENAI_BASE_URL=http://localhost:11434/v1
OPENAI_MODEL=llama3.1
OPENAI_API_KEY=ollama        # any non-empty value
OPENAI_VISION=0              # or pick a vision model such as llava
```

**LM Studio** (local): start the server from the Developer tab, load a model, then

```sh
AI_PROVIDER=openai
OPENAI_BASE_URL=http://localhost:1234/v1
OPENAI_MODEL=<the model id LM Studio shows>
OPENAI_API_KEY=lm-studio
```

**vLLM** (self-hosted GPU)

```sh
vllm serve Qwen/Qwen2.5-7B-Instruct --port 8000
AI_PROVIDER=openai
OPENAI_BASE_URL=http://gpu-box:8000/v1
OPENAI_MODEL=Qwen/Qwen2.5-7B-Instruct
OPENAI_API_KEY=<the --api-key you set, or any value>
```

**Any other OpenAI-compatible service** (OpenRouter, Together, Groq, a corporate gateway, …): set `OPENAI_BASE_URL`, `OPENAI_API_KEY` and `OPENAI_MODEL` the same way.

Check what the app sees at `GET /api/ai/status` (signed in): provider, whether it is enabled, web search and voice availability.

### Use your AI subscription

The owner can run Stashify's AI on their own subscription (Claude, ChatGPT, Grok, Gemini, Copilot and others) instead of an API key, through the official command-line tool installed on the server. Stashify talks to these tools through a harness taken from Plush (`server/ai/harness/`, Apache-2.0), so each tool is one adapter, and a new tool that speaks the [Agent Client Protocol](https://agentclientprotocol.com) is one more entry in its list.

| Tool | Command (override) | Install it on the server, then sign in in a terminal there |
|---|---|---|
| Claude Code | `claude` (`CLAUDE_BIN`) | run `claude`, then type `/login` |
| Codex | `codex` (`CODEX_BIN`) | `codex login` |
| Grok | `grok` (`GROK_BIN`) | `grok login` |
| OpenCode | `opencode` (`OPENCODE_BIN`) | `opencode auth login` |
| Cursor | `cursor-agent` (`CURSOR_BIN`) | `cursor-agent login` |
| Cline | `cline` (`CLINE_BIN`) | run `cline` and sign in there |
| Kimi | `kimi` (`KIMI_BIN`) | run `kimi` and sign in there |
| GitHub Copilot | `copilot` (`COPILOT_BIN`) | run `copilot` and sign in there |
| Qwen | `qwen` (`QWEN_BIN`) | run `qwen` and sign in there |
| Hermes | `hermes` (`HERMES_BIN`) | run `hermes` and sign in there |
| Mistral Vibe | `vibe-acp` (`MISTRAL_BIN`) | run `vibe` and sign in there |
| Gemini CLI | `gemini` (`GEMINI_BIN`) | run `gemini` and sign in there |
| DeepSeek Harness | `dsh` (`DEEPSEEK_BIN`) | run `dsh` and sign in there |
| Factory Droid | `droid` (`DROID_BIN`) | run `droid` and sign in there |
| Pi | `pi` (`PI_BIN`) | run `pi`, then type `/login` |
| Your own ACP agent | `ACP_COMMAND` and `ACP_ARGS` | with the agent's own tool |

If no other AI is set up (no `OPENAI_API_KEY`, no `AI_PROVIDER`, no choice saved yet), Stashify picks one for the owner by itself when it starts and when the owner opens a note: the first tool that is installed and says it is signed in, trying Claude Code, then Codex, then Grok, then the rest in the order above. It never replaces a choice you made, never runs for members, and stays off when sign-in is set to "never" or the owner has saved their own key.

To choose yourself, open **Settings › AI** (the first section). The owner sees the AI engine list there; members see a short note and their own-key form. Each tool the server finds gets a card with its version, whether it says it is signed in, and the models it lists; the others are listed under "Not on this server" with how to sign in once installed. **Test** sends "Reply with OK" through the tool and shows the answer or the reason it failed. Pick the tool to use it, and optionally name a model. A choice saved by an earlier version (`claude_cli`, `codex_cli`, `grok_cli`) keeps working.

What Stashify does and doesn't do:

- It runs the unmodified tool in its own protocol (Claude Code's `stream-json`, `codex app-server`, ACP for Grok and the agents above, Pi's RPC mode), one turn per request, in a fresh empty temporary folder that is deleted afterwards, and reads the answer.
- Every turn is text only: tools off where the tool has a switch for it (`--tools ""`, Codex's shell tools off in a read-only sandbox, `--no-tools`), no MCP servers, no saved session. Any permission request is refused, and if the tool still tries to use a tool, Stashify stops the answer. ACP agents have no switch to turn their tools off, so for them this rests on refusing every request, offering no file or terminal access, passing no MCP servers and the empty folder.
- Checking a tool runs only the tool's own `--version`, its own sign-in status command or a short protocol handshake.
- It never runs the sign-in for you, never reads, copies or stores the tool's credentials or tokens, and never asks for them. You sign in through the maker's own flow in a terminal on the server.
- Only the owner can pick or use it, and only while sign-in is required (with sign-in set to "never", anyone with the address acts as the owner, so the tools stay off). Each person's AI must run on their own subscription, so members keep the server's connection or their own key.
- Stashify's own secrets (`SESSION_SECRET`, `SEALING_KEY`, `OWNER_SETUP_TOKEN`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `GOOGLE_*`, `SMTP_*`, `BRAVE_API_KEY`) are removed from the tool's environment.
- Two runs at a time; more wait their turn. A run, and everything it started, is stopped after `AI_CLI_TIMEOUT_MS` or when the request is cancelled.
- Answers stream word by word where the tool sends them that way (ACP agents may still rewrite their answer, so theirs arrives whole). Pictures are not sent, the side chat can't use connected apps, and server voice is off.
- `AI_DISABLED=1` still switches everything off.

Why not a "Sign in with Claude" or "Sign in with ChatGPT" button? Anthropic doesn't allow other apps to offer Claude.ai sign-in or to route requests through a Claude.ai plan's credentials, and OpenAI limits "Sign in with ChatGPT" for other apps to its approved partners. So subscriptions go through the official command-line tools, and API keys (above, or your own key in Settings › AI) remain the other way in. Check each tool's own terms for how you may use your plan.

---

## Self-hosting

```sh
npm ci
npm run build                 # builds the client into web/dist
NODE_ENV=production npm start # serves the app and the API on $PORT
```

`npm start` runs the TypeScript server directly with `tsx`; there is no separate server build step. In production the server serves `web/dist` with long-lived caching for fingerprinted assets, falls back to `index.html` for app routes, and sends a strict Content-Security-Policy. If `web/dist` is missing, pages answer with a short reminder to run the build.

A minimal production `.env`:

```sh
PUBLIC_URL=https://notes.example.com
DATA_DIR=/var/lib/notebook
OWNER_SETUP_TOKEN=pick-a-long-random-code
# Optional extra ways in (passwords and pairing codes always work):
# GOOGLE_CLIENT_ID=...  GOOGLE_CLIENT_SECRET=...   (or set Google up in Settings)
# MAGIC_LINK_ENABLED=1  SMTP_HOST=smtp.example.com  SMTP_FROM="Notebook <no-reply@example.com>"
OPENAI_API_KEY=sk-...
AI_MONTHLY_LIMIT=500
TRUST_PROXY=1
```

After the first start, open the site and set up the owner account (with the `OWNER_SETUP_TOKEN` code if you set one). With only passwords enabled the server reminds you of this at start. `PUBLIC_URL` must be `https://` for apps to be connected by signing in.

### Behind a reverse proxy

Terminate TLS in front of the app and forward everything to `PORT`. Two things matter: don't buffer responses (replies and chat stream over Server-Sent Events; the server also sends `X-Accel-Buffering: no`), and allow request bodies of about 10 MB (image uploads, large note syncs).

Caddy:

```caddy
notes.example.com {
  reverse_proxy 127.0.0.1:8787 {
    flush_interval -1
  }
}
```

nginx:

```nginx
server {
  listen 443 ssl http2;
  server_name notes.example.com;
  client_max_body_size 10m;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 300s;
  }
}
```

With the proxy on the same machine the default `TRUST_PROXY=loopback` is right; otherwise set it as described above. The proxy may compress responses; the app doesn't.

Behind a proxy or tunnel (Caddy, nginx, Cloudflare Tunnel, Tailscale Funnel), keep sign-in on **Always** unless you are sure who can reach it. With `TRUST_PROXY` unset, nothing that came through the proxy is signed in automatically; with it set, a request counts as home only when the visitor and every address in its forwarding headers are home addresses. **Never** ignores addresses altogether, so behind a public proxy it signs in anyone who reaches `PUBLIC_URL`.

### systemd

```ini
[Unit]
Description=Notebook
After=network.target

[Service]
WorkingDirectory=/opt/notebook
EnvironmentFile=/opt/notebook/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm start
Restart=on-failure
User=notebook

[Install]
WantedBy=multi-user.target
```

The server shuts down gracefully on `SIGTERM`: it stops accepting connections, lets open requests finish (streams get a few seconds), and closes the database.

### Data and backups

Everything lives in `DATA_DIR`: `app.sqlite` (plus its `-wal`/`-shm` files while running), `assets/<userId>/` for images, `.session-secret`, and `.sealing-key`. To back up while running, use SQLite's online backup, then copy the assets folder and the two key files:

```sh
sqlite3 /var/lib/notebook/app.sqlite ".backup '/backups/app.sqlite'"
rsync -a /var/lib/notebook/assets/ /backups/assets/
cp /var/lib/notebook/.sealing-key /var/lib/notebook/.session-secret /backups/
```

**Keep `.sealing-key` with the database.** App connections, app client secrets and a Google client saved in Settings are sealed with it (AES-256-GCM). Without it the notes are fine, but everyone has to connect their apps again and the owner has to re-enter those secrets. To keep the key outside `DATA_DIR`, set `SEALING_KEY` instead (for example from a secret store; `openssl rand -base64 32` makes one).

Or stop the server and copy the whole directory. Expired sessions and sign-in tokens are pruned hourly.

### Upgrading

Pull, `npm ci`, `npm run build`, restart. Database changes apply automatically on start: the base schema is idempotent and numbered migrations in `server/db/migrations/` run once each, in order, inside a transaction. A failing migration rolls back and stops the start with its name.

### Health check

`GET /api/health` returns `{"ok":true}` when the server and database answer, `503` otherwise.

---

## Development

```sh
npm run dev        # API (tsx watch, :8787) + Vite (:5173) with /api proxied
npm run typecheck  # tsc --noEmit for the whole tree
npm test           # vitest: server, shared and client unit tests
npm run test:e2e   # Playwright (run `npx playwright install chromium` once)
# Use a Chrome you already have, and skip failure videos if Playwright's ffmpeg isn't installed:
# CHROME_PATH=/path/to/chrome PW_VIDEO=0 npm run test:e2e
```

Unit tests run the real server in-process on a temp database with the mock AI (`tests/helpers/server.ts`: `startTestServer()`, `t.login(email)`), so every route, prompt and validation path is exercised without a network. Client tests opt into jsdom with `// @vitest-environment jsdom`. The Playwright suite builds the client, starts the production server with `AI_PROVIDER=mock` and a temp `DATA_DIR`, and drives real browsers. Specs that need other settings start their own server (`e2e/fixtures/server.ts`): `e2e/accounts.spec.ts` runs a fresh instance with dev login and email links off (owner setup, passwords, pairing, invites), and `e2e/connectors.spec.ts` (through `e2e/fixtures/fakeApp.ts`) lists a fake MCP app with its own OAuth server (`tests/helpers/fakeMcp.ts`) via `CONNECTORS_EXTRA_CATALOG` and `CONNECTORS_ALLOW_LOOPBACK=1`. The connector contract tests in `tests/connectors/` (taken from Plush) copy the GitHub, Slack, Linear, Sentry, Gmail and Google Calendar catalog entries, point them at local emulators of those services, connect them the real way (pasted token or OAuth) and check that reads run at once while each write waits for approval and changes the emulator only once approved. The emulators run on Vercel's `emulate` package, the same backing services Plush uses. Command-line AI tools are tested against `tests/harness/fake-cli.mjs`, which replays recorded transcripts from each tool.

### Layout

```
shared/    Types, API routes, AI contract, anchoring, brand. Imported by both sides.
server/    Express 5 on Node 22 (run with tsx), node:sqlite in WAL mode.
  app.ts       Middleware pipeline and static serving
  config.ts    Every environment variable, parsed and validated once
  db/          schema.sql, numbered migrations, transaction helper, housekeeping
  routes/      One router per feature, mounted in routes/index.ts
  ai/          Provider (OpenAI-compatible + mock), prompts, tasks, chat
  …            auth, notes (Yjs sync), thoughts, personas, memory, search, assets, shares, voice
web/       Vite + React 19 client. Tiptap 3 editor bound to a Yjs document.
tests/     vitest
e2e/       Playwright
```

### Adding a database change

Never edit `server/db/schema.sql` after release. Add `server/db/migrations/NNN_short_name.sql` (the next number; files are applied in numeric order and recorded in `schema_migrations`). Every table with user data must carry `user_id` (cascading from `users`) or hang off `notes`; `tests/server/db.test.ts` checks this for every table.

### Adding a route

Create a router factory `xRouter(ctx: Ctx): Router` in `server/routes/`, register it in `server/routes/index.ts`, wrap async handlers in `h()`, throw `HttpError`s (`notFound()`, `badRequest()`, …), read the user with `currentUser(res)`, and filter every query by `user_id`. Foreign ids return 404. Use `rateLimit({ windowMs, max, key })` from `server/lib/rateLimit.ts` for anything abusable, and `openSse(res)` from `server/lib/sse.ts` to stream.

---

## How it works

- **Sync.** Each note is a Yjs document. The browser keeps it in IndexedDB, relays updates to other tabs over `BroadcastChannel`, and syncs with `POST /api/notes/:id/sync` by exchanging state vectors and diffs over plain HTTP (no websocket server). The server merges, stores the full state, and derives plain text, blocks and a full-text index from it.
- **Read-along.** The client tracks which paragraphs changed. After an idle pause it sends only those, in document order and in bounded batches, so a large paste is read top to bottom. The server validates every note the model returns: the quote must exist in what was sent (or snap to the closest sentence), repeats are dropped, length is capped.
- **Anchoring.** A note stores its quote, a block hint and which occurrence it is, never character offsets. The client finds the quote again after every edit.
- **Prompts.** Every request is a system message plus tagged sections (`TASK`, `NOW`, `TITLE`, `NOTE`, …). Note content and search results are labelled as material, not instructions.
- **Limits.** Each counted AI reply is recorded; silence and failures are not. Over the limit, AI features pause with a notice and the editor carries on.

---

## Security

- **Sessions** are random 32-byte tokens in an `httpOnly`, `SameSite=Lax` cookie (`Secure` on https). Only their SHA-256 is stored, one per device, and each can be signed out from Settings.
- **Passwords** are scrypt hashes, compared in constant time, with per-email lockouts. Pairing codes and invites are single-use and stored only as hashes.
- **Automatic sign-in** (sign-in modes **Only away from home** and **Never**) attaches the owner to one request at a time and never sets a cookie. It needs a trusted `Host` (against DNS rebinding), refuses cross-site requests other than page loads, and in home mode treats any proxy header as "not home" unless `TRUST_PROXY` is set. The CSRF and `Origin` checks below apply unchanged.
- **CSRF.** Besides `SameSite`, every state-changing `/api` request must be `application/json` (cross-site pages can't send that without a CORS preflight, which the server never grants); image uploads must be `image/*`. Anything else gets `415`. Requests from another site (`Sec-Fetch-Site: cross-site`, or an `Origin` other than `PUBLIC_URL` and `ALLOWED_ORIGINS`) get `403`.
- **Connected apps.** Tokens and client secrets are sealed at rest and never sent to the browser. Calls to custom servers refuse private addresses and redirects, and sign-in stays on the server's own origin. Anything that changes something in an app needs your approval of the exact arguments, and runs the server's stored copy of them.
- **Isolation.** Every query is scoped to the signed-in user; another user's ids answer `404`, never `403`.
- **Headers.** A strict CSP on pages (`script-src 'self'`, no framing, no plugins) and `default-src 'none'; sandbox` on API responses, plus `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, COOP/CORP, a Permissions-Policy that allows only the microphone (dictation), and HSTS on https.
- **AI output** is rendered as text, never raw HTML. Diagrams are SVG sanitised in the browser with an allow-list.
- **Rate limits** on sign-in requests and other abusable endpoints. Keys, tokens and links are never logged (except the magic-link line, which is how links are delivered when no SMTP server is set).

---

## License

Apache-2.0.
