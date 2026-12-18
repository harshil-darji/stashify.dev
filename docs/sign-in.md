# Signing in

[← Back to the README](../README.md)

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

Automatic sign-in doesn't relax anything else: changes still have to come from the notebook's own pages (see [Security](security.md)).

**Removing your password.** In **Settings › People & access**, "Remove password" asks for your current password. It is refused while sign-in is set to **Always** and you have no other way in (Google linked to your account, or email links turned on); for the same reason **Always** can't be chosen while you have no password and no other way in. You can set a password again at any time in **Settings › Sign-in & devices**, also from a device that signs in automatically.

**Passwords** are at least 12 characters (a short sentence works well) and are stored as scrypt hashes. Five wrong tries for one email from one address lock that pair for five minutes; twenty from anywhere lock the email for fifteen. Anyone who signed in another way can add a password in **Settings › Sign-in & devices**; changing it signs out your other devices unless you untick that.

**Pairing codes.** In **Settings › Sign-in & devices**, "Sign in another device" shows an 8-digit code that works once, for 10 minutes. On the other device choose "Use a code from another device" and type it. The same page lists every signed-in device (renamable) and signs any of them out, or all but this one.

**Who can create an account** is the owner's choice in **Settings › People & access**:

- **Invite only** (the default in production). The owner creates invite links there, optionally tied to one email address. A link creates one account and works for 7 days. An invite carries through every sign-in method: password, email link or Google.
- **Anyone with the link can sign up.**

Existing accounts can always sign in. While `ENABLE_DEV_LOGIN` is on, sign-ups are always open.

**Email links** (`MAGIC_LINK_ENABLED=1`) are sent through your SMTP server when `SMTP_HOST` is set, and otherwise written to the server log. A link works once, for 15 minutes.

**Google sign-in** can be set up two ways:

- In **Settings › People & access**, the owner pastes a client ID and secret. The secret is stored sealed (see [Data and backups](self-hosting.md#data-and-backups)) and never shown again.
- With `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. If both are set, the environment wins and Settings only shows it.

Either way, create an OAuth client of type *Web application* in the Google Cloud console and add the redirect URI `$PUBLIC_URL/api/auth/google/callback` (Settings shows it with a Copy button), for example `https://notes.example.com/api/auth/google/callback`. The flow uses the authorization code grant with `state` and PKCE (S256), asks only for `openid email profile`, and links accounts by Google's subject id or verified email.

**Dev login** (`ENABLE_DEV_LOGIN=1`, always on in development) signs in as any email with no check. It is for local development and tests only.

The owner can't delete their own account while other people still have accounts. A sole owner may, and the next visitor then sets the site up again.
