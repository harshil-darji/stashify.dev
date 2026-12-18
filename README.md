<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg">
    <img src="docs/brand/logo.svg" alt="Stashify" width="360">
  </picture>
</p>

<p align="center">
  <b>The notebook that reads along and asks the right question.</b><br>
  Open source. Self-hosted. Quiet until it matters.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-34407a"></a>
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-22.13%2B-b0832c">
  <img alt="Works offline" src="https://img.shields.io/badge/works-offline-46613a">
</p>

![Stashify: you write, and a question appears in the margin beside the sentence it is about](docs/brand/hero.png)

## Why "Stashify"?

A stash is where you keep the things worth coming back to. Stashify is that for your thinking: a place to stash ideas, drafts and half-formed arguments, with a reader beside you that asks the one question that makes them worth keeping.

You write. It reads along. When a sentence deserves a second look, a short note appears in the margin, tied to that exact sentence. When nothing needs saying, it says nothing.

## What it does

- **Margin notes, not chatter.** A pause in your typing, a dotted underline, one question in the margin. Reply, resolve, dismiss or pin it, or clear them all in one click when it gets noisy.
- **Your words stay yours.** It won't write your work for you. Flip on **Co-writer** for a note when you do want drafts.
- **Ask it anything about the note.** A side chat that knows the whole note, the web (with sources, no setup needed) and your other notes if you let it.
- **Steer it.** Give a note a goal ("quiz me, don't give answers") or pick a reviewer persona: skeptic, editor, tutor, or your own.
- **Diagrams** drawn as SVG, step by step. **Voice** in and out. **Share links** and Markdown export.
- **Any AI.** An OpenAI-compatible key, a local model, or the Claude Code, Codex or Grok you're already signed in to.
- **Never lose a word.** Offline drafts, multi-tab sync (Yjs) and full Markdown with tables, task lists and math.
- **Connect your apps.** GitHub, Linear, Slack, Gmail and 20+ more, read freely, with a yes from you before anything changes.

## Run it

You need Node 22.13 or newer.

```sh
git clone https://github.com/harshil-darji/stashify.dev
cd stashify.dev
npm install
npm run dev
```

Open <http://localhost:5173> and start writing.

- **AI:** if Claude Code, Codex or Grok is signed in on your machine, Stashify uses it on its own. Or put `OPENAI_API_KEY` in `.env` (copy `.env.example`). Just looking around? `AI_PROVIDER=mock npm run dev`.
- **Put it online:** `npm run build && npm start`, then see [Self-hosting](docs/self-hosting.md).

## Learn more

[Features and screenshots](docs/features.md) · [Quick start](docs/quick-start.md) · [Signing in](docs/sign-in.md) · [Connect apps](docs/connect-apps.md) · [AI providers](docs/ai-providers.md) · [Configuration](docs/configuration.md) · [Self-hosting](docs/self-hosting.md) · [Development](docs/development.md) · [Security](docs/security.md) · [Credits](docs/credits.md)

## License

[Apache-2.0](LICENSE). Parts come from Plush; see [Credits](docs/credits.md).
