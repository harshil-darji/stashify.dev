# Security

[← Back to the README](../README.md)

- **Sessions** are random 32-byte tokens in an `httpOnly`, `SameSite=Lax` cookie (`Secure` on https). Only their SHA-256 is stored, one per device, and each can be signed out from Settings.
- **Passwords** are scrypt hashes, compared in constant time, with per-email lockouts. Pairing codes and invites are single-use and stored only as hashes.
- **Automatic sign-in** (sign-in modes **Only away from home** and **Never**) attaches the owner to one request at a time and never sets a cookie. It needs a trusted `Host` (against DNS rebinding), refuses cross-site requests other than page loads, and in home mode treats any proxy header as "not home" unless `TRUST_PROXY` is set. The CSRF and `Origin` checks below apply unchanged.
- **CSRF.** Besides `SameSite`, every state-changing `/api` request must be `application/json` (cross-site pages can't send that without a CORS preflight, which the server never grants); image uploads must be `image/*`. Anything else gets `415`. Requests from another site (`Sec-Fetch-Site: cross-site`, or an `Origin` other than `PUBLIC_URL` and `ALLOWED_ORIGINS`) get `403`.
- **Connected apps.** Tokens and client secrets are sealed at rest and never sent to the browser. Calls to custom servers refuse private addresses and redirects, and sign-in stays on the server's own origin. Anything that changes something in an app needs your approval of the exact arguments, and runs the server's stored copy of them.
- **Web search** runs only for a question asked with the Web toggle on. The question text goes to the search source in use: the owner's own AI tool (Claude Code or Codex, in a turn that may only search), Wikipedia, Brave or your SearXNG. Results are cleaned (plain text, http(s) links without credentials) before the AI or the page sees them, and search queries are never logged.
- **Isolation.** Every query is scoped to the signed-in user; another user's ids answer `404`, never `403`.
- **Headers.** A strict CSP on pages (`script-src 'self'`, no framing, no plugins) and `default-src 'none'; sandbox` on API responses, plus `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, COOP/CORP, a Permissions-Policy that allows only the microphone (dictation), and HSTS on https.
- **AI output** is rendered as text, never raw HTML. Diagrams are SVG sanitised in the browser with an allow-list.
- **Rate limits** on sign-in requests and other abusable endpoints. Keys, tokens and links are never logged (except the magic-link line, which is how links are delivered when no SMTP server is set).
