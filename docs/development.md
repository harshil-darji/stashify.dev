# Development

[← Back to the README](../README.md)

## Build and test

The app's name lives in one place, `shared/brand.ts` (`APP_NAME`, `AI_CALL_NAME`); change it there and the whole app follows. The logo and README hero are made by `scripts/brand/logo.py` and `scripts/brand/hero.mjs`.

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

## How it works

- **Sync.** Each note is a Yjs document. The browser keeps it in IndexedDB, relays updates to other tabs over `BroadcastChannel`, and syncs with `POST /api/notes/:id/sync` by exchanging state vectors and diffs over plain HTTP (no websocket server). The server merges, stores the full state, and derives plain text, blocks and a full-text index from it.
- **Read-along.** The client tracks which paragraphs changed. After an idle pause it sends only those, in document order and in bounded batches, so a large paste is read top to bottom. The server validates every note the model returns: the quote must exist in what was sent (or snap to the closest sentence), repeats are dropped, length is capped.
- **Anchoring.** A note stores its quote, a block hint and which occurrence it is, never character offsets. The client finds the quote again after every edit.
- **Prompts.** Every request is a system message plus tagged sections (`TASK`, `NOW`, `TITLE`, `NOTE`, …). Note content and search results are labelled as material, not instructions.
- **Limits.** Each counted AI reply is recorded; silence and failures are not. Over the limit, AI features pause with a notice and the editor carries on.
