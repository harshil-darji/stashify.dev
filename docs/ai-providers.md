# AI providers

[← Back to the README](../README.md)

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

## Use your AI subscription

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
- Every answer turn is text only: tools off where the tool has a switch for it (`--tools ""`, Codex's shell tools off in a read-only sandbox, `--no-tools`), no MCP servers, no saved session. Any permission request is refused, and if the tool still tries to use a tool, Stashify stops the answer. ACP agents have no switch to turn their tools off, so for them this rests on refusing every request, offering no file or terminal access, passing no MCP servers and the empty folder.
- Web search is the one exception, and only for Claude Code and Codex: when you ask with the Web toggle on and web search is left on `auto`, Stashify runs one separate search turn that may use the tool's own web search and nothing else (Claude Code: `--tools WebSearch`, only its WebSearch ask approved; Codex: read-only, shell tools off, `web_search="live"`), and asks for the pages as JSON. Any other tool use stops it, and if it fails Stashify searches Wikipedia instead. See [Web search](configuration.md#web-search).
- Checking a tool runs only the tool's own `--version`, its own sign-in status command or a short protocol handshake.
- It never runs the sign-in for you, never reads, copies or stores the tool's credentials or tokens, and never asks for them. You sign in through the maker's own flow in a terminal on the server.
- Only the owner can pick or use it, and only while sign-in is required (with sign-in set to "never", anyone with the address acts as the owner, so the tools stay off). Each person's AI must run on their own subscription, so members keep the server's connection or their own key.
- Stashify's own secrets (`SESSION_SECRET`, `SEALING_KEY`, `OWNER_SETUP_TOKEN`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `GOOGLE_*`, `SMTP_*`, `BRAVE_API_KEY`) are removed from the tool's environment.
- Two runs at a time; more wait their turn. A run, and everything it started, is stopped after `AI_CLI_TIMEOUT_MS` or when the request is cancelled.
- Answers stream word by word where the tool sends them that way (ACP agents may still rewrite their answer, so theirs arrives whole). Pictures are not sent, the side chat can't use connected apps, and server voice is off.
- `AI_DISABLED=1` still switches everything off.

Why not a "Sign in with Claude" or "Sign in with ChatGPT" button? Anthropic doesn't allow other apps to offer Claude.ai sign-in or to route requests through a Claude.ai plan's credentials, and OpenAI limits "Sign in with ChatGPT" for other apps to its approved partners. So subscriptions go through the official command-line tools, and API keys (above, or your own key in Settings › AI) remain the other way in. Check each tool's own terms for how you may use your plan.
