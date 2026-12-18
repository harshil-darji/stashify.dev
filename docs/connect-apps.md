# Connect apps

[← Back to the README](../README.md)

In **Settings › Connect apps**, each person connects their own accounts in other apps, and the side chat can then use them. Apps talk the [Model Context Protocol](https://modelcontextprotocol.io) over HTTP; the server keeps the connection and makes every call, so tokens never reach the browser.

**The catalog** lists reviewed apps by kind: research (web search, model hubs), docs (developer documentation), meeting notes, work trackers, code, design, mail and calendar, and publishing. Apps without accounts just need **Turn on**. Notion and Google Drive aren't in the catalog; an owner can add a remote MCP server they offer as a custom server.

**Signing in to an app** opens a small window at the app, which comes back to `$PUBLIC_URL/api/connectors/oauth/callback`. Most apps register this site with them on the spot (OAuth dynamic client registration), with PKCE and `state`. This needs `PUBLIC_URL` to be `https://`; plain `http://` is accepted only on `localhost`/`127.0.0.1` for development. Otherwise the Sign in buttons are replaced by a note, and apps that take a token still work.

- **Manual clients.** A few apps (Gmail, Google Calendar, Asana) don't let sites register themselves. The owner creates an OAuth client in that app's developer console with the redirect URI `$PUBLIC_URL/api/connectors/oauth/callback`, then pastes its ID and secret under **Add a client** on the app's tile. Until then members see "Ask the owner to add a client".
- **Pasted tokens.** Some apps take a personal token instead (GitHub, Slack), or as an alternative to signing in (for example Linear, Todoist, Airtable). Where the app offers it, the token is checked once and the account name shown on the tile.

**Custom servers.** The owner can add any remote MCP server by name and URL. It must be `https://` and may not point at a private or loopback address (unless `CONNECTORS_ALLOW_LOOPBACK=1`), and its sign-in endpoints must be on the same origin. Custom servers are marked **Unreviewed**, and every call to them asks first, reads included. Removing one disconnects everyone.

**What the AI may do** is set per connection: **Off**, **Read only** (the default) or **Read & write**. The connection panel lists the app's tools, what each does (reads, makes changes, deletes) and which are offered.

**Approvals.** On a reviewed app, read tools run on their own and show up as a line above the answer. Any tool that makes changes or deletes, and any tool of a custom server, pauses the answer on a card with the app, the tool and the exact arguments it will send. **Allow once** runs exactly that call, once, and the answer carries on; **Don't allow** runs nothing and the AI is told you declined. A card waits 15 minutes, and sending a new message also retires it. Tool results are passed to the model as material, never as instructions, and are clipped.

Only the side chat uses apps. Read-along and margin threads never do.
