// OWNER: S02 auth. Sends magic-link emails. Hand-written minimal SMTP client (no mail library):
// implicit TLS (SMTPS, port 465) or STARTTLS, AUTH PLAIN, one message per connection.
//
// Environment (read from process.env, so config.ts stays untouched):
//   SMTP_HOST            enables email delivery; unset = links go to the server log instead
//   SMTP_PORT            default 587 (465 when SMTP_SECURE=1)
//   SMTP_SECURE=1        implicit TLS from the first byte (default when SMTP_PORT=465)
//   SMTP_USER, SMTP_PASS optional AUTH PLAIN credentials
//   SMTP_FROM            e.g. "Notebook <no-reply@example.com>" (required with SMTP_HOST)
//   SMTP_ALLOW_INSECURE=1  permit a cleartext connection to a non-loopback host (not recommended)
// A connection to anything but loopback must be TLS (implicit or STARTTLS) unless
// SMTP_ALLOW_INSECURE=1, because the email carries a sign-in token.
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { APP_NAME } from '../../shared/brand';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(m: MailMessage): Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
  allowInsecure: boolean;
  timeoutMs: number;
  /** Extra CA certificates (tests). */
  ca?: string | Buffer;
}

export function smtpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  // An empty value (`SMTP_PORT=` copied from .env.example) means "use the default", like unset.
  const val = (k: string): string | undefined => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };
  const host = val('SMTP_HOST');
  if (!host) return null;
  const from = val('SMTP_FROM');
  if (!from) throw new Error('SMTP_FROM is required when SMTP_HOST is set');
  const secureFlag = val('SMTP_SECURE');
  const port = Number(val('SMTP_PORT') ?? (secureFlag === '1' ? 465 : 587));
  return {
    host,
    port,
    secure: secureFlag === '1' || (secureFlag === undefined && port === 465),
    user: val('SMTP_USER') ?? null,
    pass: env.SMTP_PASS ? env.SMTP_PASS : null,
    from,
    allowInsecure: val('SMTP_ALLOW_INSECURE') === '1',
    timeoutMs: Number(val('SMTP_TIMEOUT_MS') ?? 15000),
  };
}

// ---------- mailer selection (overridable for tests) ----------

let override: Mailer | null | undefined;
let fromEnv: { key: string; mailer: Mailer | null } | null = null;

/** Tests: force a mailer (or null = "no mailer, log instead"). Pass undefined to go back to env. */
export function setMailerOverride(m: Mailer | null | undefined): void {
  override = m;
}

/** The configured mailer, or null when SMTP isn't set up. */
export function getMailer(env: NodeJS.ProcessEnv = process.env): Mailer | null {
  if (override !== undefined) return override;
  const key = [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_SECURE, env.SMTP_USER, env.SMTP_FROM].join('|');
  if (!fromEnv || fromEnv.key !== key) {
    const cfg = smtpConfigFromEnv(env);
    fromEnv = { key, mailer: cfg ? createSmtpMailer(cfg) : null };
  }
  return fromEnv.mailer;
}

// ---------- message ----------

export function magicLinkEmail(to: string, url: string): MailMessage {
  return {
    to,
    subject: `Your sign-in link for ${APP_NAME}`,
    text: [
      'Hello,',
      '',
      `Here is your link to sign in to ${APP_NAME}:`,
      '',
      url,
      '',
      'It works once and expires in 15 minutes.',
      "If you didn't ask for it, you can ignore this email; nothing changes.",
    ].join('\r\n'),
  };
}

const hasLineBreak = (s: string): boolean => /[\r\n]/.test(s);

/** The bare address inside "Name <addr>" (or the whole string). */
export function envelopeAddress(s: string): string {
  const m = /<([^<>\s]+)>\s*$/.exec(s);
  return (m ? m[1] : s).trim();
}

function encodeHeader(s: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

function wrap76(s: string): string {
  return s.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

export function buildMime(from: string, m: MailMessage, now = new Date()): string {
  if ([from, m.to, m.subject].some(hasLineBreak)) throw new Error('header injection');
  const domain = envelopeAddress(from).split('@')[1] || 'localhost';
  const headers = [
    `From: ${from}`,
    `To: <${m.to}>`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
  ];
  return `${headers.join('\r\n')}\r\n\r\n${wrap76(Buffer.from(m.text, 'utf8').toString('base64'))}\r\n`;
}

/** RFC 5321 4.5.2: a line starting with "." gets one more. */
export function dotStuff(body: string): string {
  return body.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

// ---------- SMTP client ----------

interface Reply { code: number; text: string }

class SmtpConnection {
  private buf = '';
  private lines: string[] = [];
  private waiter: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;
  socket: net.Socket;

  constructor(socket: net.Socket, private timeoutMs: number) {
    this.socket = socket;
    this.attach(socket);
  }

  private onData = (d: Buffer) => {
    this.buf += d.toString('latin1');
    let i: number;
    while ((i = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) this.flush();
    }
  };
  private onError = (e: Error) => this.fail(e);
  private onClose = () => this.fail(new Error('SMTP connection closed'));
  private onTimeout = () => { this.fail(new Error('SMTP timeout')); this.socket.destroy(); };

  attach(s: net.Socket): void {
    s.on('data', this.onData);
    s.on('error', this.onError);
    s.on('close', this.onClose);
    s.setTimeout(this.timeoutMs, this.onTimeout);
  }

  detach(): net.Socket {
    const s = this.socket;
    s.off('data', this.onData);
    s.off('error', this.onError);
    s.off('close', this.onClose);
    s.setTimeout(0);
    s.off('timeout', this.onTimeout);
    return s;
  }

  replace(s: net.Socket): void {
    this.socket = s;
    this.buf = '';
    this.lines = [];
    this.attach(s);
  }

  private done: Reply[] = [];
  private flush(): void {
    const last = this.lines[this.lines.length - 1];
    const reply: Reply = { code: Number(last.slice(0, 3)), text: this.lines.map((l) => l.slice(4)).join('\n') };
    this.lines = [];
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.resolve(reply); } else this.done.push(reply);
  }

  private fail(e: Error): void {
    if (!this.failure) this.failure = e;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.reject(e); }
  }

  read(): Promise<Reply> {
    const ready = this.done.shift();
    if (ready) return Promise.resolve(ready);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }

  async expect(codes: number[], what: string): Promise<Reply> {
    const r = await this.read();
    if (!codes.includes(r.code)) throw new Error(`SMTP ${what} failed: ${r.code}`);
    return r;
  }

  async cmd(line: string, codes: number[], what = line.split(' ')[0]): Promise<Reply> {
    this.socket.write(line + '\r\n');
    return this.expect(codes, what);
  }
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
}

function connect(cfg: SmtpConfig): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s: net.Socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: net.isIP(cfg.host) ? undefined : cfg.host, ca: cfg.ca })
      : net.connect({ host: cfg.host, port: cfg.port });
    const t = setTimeout(() => { s.destroy(); reject(new Error('SMTP connect timeout')); }, cfg.timeoutMs);
    s.once(cfg.secure ? 'secureConnect' : 'connect', () => { clearTimeout(t); s.off('error', onErr); resolve(s); });
    const onErr = (e: Error) => { clearTimeout(t); reject(e); };
    s.once('error', onErr);
  });
}

function upgrade(cfg: SmtpConfig, plain: net.Socket): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket: plain, servername: net.isIP(cfg.host) ? undefined : cfg.host, ca: cfg.ca });
    s.once('secureConnect', () => { s.off('error', reject); resolve(s); });
    s.once('error', reject);
  });
}

export function createSmtpMailer(cfg: SmtpConfig): Mailer {
  return {
    async send(m: MailMessage): Promise<void> {
      if (hasLineBreak(m.to) || hasLineBreak(cfg.from)) throw new Error('header injection');
      const fromAddr = envelopeAddress(cfg.from);
      const sock = await connect(cfg);
      const c = new SmtpConnection(sock, cfg.timeoutMs);
      try {
        await c.expect([220], 'greeting');
        const helo = 'localhost';
        let ehlo = await c.cmd(`EHLO ${helo}`, [250]);
        let encrypted = cfg.secure;
        if (!encrypted && /^STARTTLS\b/im.test(ehlo.text)) {
          await c.cmd('STARTTLS', [220]);
          const secureSock = await upgrade(cfg, c.detach());
          c.replace(secureSock);
          encrypted = true;
          ehlo = await c.cmd(`EHLO ${helo}`, [250]);
        }
        if (!encrypted && !isLoopback(cfg.host) && !cfg.allowInsecure) {
          throw new Error('SMTP server offers no TLS; refusing to send a sign-in link in cleartext');
        }
        if (cfg.user) {
          const creds = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass ?? ''}`, 'utf8').toString('base64');
          await c.cmd(`AUTH PLAIN ${creds}`, [235], 'AUTH');
        }
        await c.cmd(`MAIL FROM:<${fromAddr}>`, [250]);
        await c.cmd(`RCPT TO:<${m.to}>`, [250, 251]);
        await c.cmd('DATA', [354]);
        c.socket.write(dotStuff(buildMime(cfg.from, m)) + '.\r\n');
        await c.expect([250], 'message');
        try { await c.cmd('QUIT', [221]); } catch { /* the message is already accepted */ }
      } finally {
        c.detach();
        c.socket.destroy();
      }
    },
  };
}
