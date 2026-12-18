# Self-hosting

[← Back to the README](../README.md)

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

## Behind a reverse proxy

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

## systemd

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

## Data and backups

Everything lives in `DATA_DIR`: `app.sqlite` (plus its `-wal`/`-shm` files while running), `assets/<userId>/` for images, `.session-secret`, and `.sealing-key`. To back up while running, use SQLite's online backup, then copy the assets folder and the two key files:

```sh
sqlite3 /var/lib/notebook/app.sqlite ".backup '/backups/app.sqlite'"
rsync -a /var/lib/notebook/assets/ /backups/assets/
cp /var/lib/notebook/.sealing-key /var/lib/notebook/.session-secret /backups/
```

**Keep `.sealing-key` with the database.** App connections, app client secrets and a Google client saved in Settings are sealed with it (AES-256-GCM). Without it the notes are fine, but everyone has to connect their apps again and the owner has to re-enter those secrets. To keep the key outside `DATA_DIR`, set `SEALING_KEY` instead (for example from a secret store; `openssl rand -base64 32` makes one).

Or stop the server and copy the whole directory. Expired sessions and sign-in tokens are pruned hourly.

## Upgrading

Pull, `npm ci`, `npm run build`, restart. Database changes apply automatically on start: the base schema is idempotent and numbered migrations in `server/db/migrations/` run once each, in order, inside a transaction. A failing migration rolls back and stops the start with its name.

## Health check

`GET /api/health` returns `{"ok":true}` when the server and database answer, `503` otherwise.
