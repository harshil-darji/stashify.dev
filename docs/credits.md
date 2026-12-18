# Credits and license

[← Back to the README](../README.md)

Stashify is released under the [Apache License 2.0](../LICENSE).

## Built on

- **Plush** (Apache-2.0). The command-line AI harness in `server/ai/harness/` (Claude Code, Codex, Grok, Gemini, Copilot and more), the connector contract tests in `tests/connectors/` and their service emulators come from Plush.
- **Vercel's `emulate`** backs the GitHub, Slack, Linear, Sentry and Google emulators used in tests.
- **Tiptap / ProseMirror** for the editor, **Yjs** for sync, **React** and **Vite** for the web app, **Express** and Node's built-in `node:sqlite` for the server.
- **Fonts:** Figtree (your words) and Literata (the AI's voice), both under the SIL Open Font License, self-hosted. The logo's lettering is drawn from them by `scripts/brand/logo.py`.
