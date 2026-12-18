// OWNER: Slice B (connectors server). URL rules and the guarded fetch every connector call uses.
//
// Catalog servers were reviewed, so only the scheme is checked. Custom servers are added by
// the owner and could point anywhere, so their fetches also:
//  - resolve the host and refuse private, loopback, link-local, CGNAT, ULA and unspecified
//    addresses (unless CONNECTORS_ALLOW_LOOPBACK),
//  - never follow redirects (redirect: 'manual'),
//  - stay on the server's own origin during OAuth (discovery, registration, token exchange).
// A DNS rebinding window remains between our lookup and undici's; see PLAN risks.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { Config } from '../config';
import { HttpError } from '../lib/http';

export const MAX_URL_CHARS = 2048;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function badUrl(message: string): HttpError {
  return new HttpError(400, 'bad_url', message);
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (isIP(h) === 4) return h.startsWith('127.');
  if (isIP(h) === 6) return h === '::1' || /^::ffff:127\./.test(h);
  return false;
}

/** PUBLIC_URL is https, or plain http on a loopback host (local development). */
export function oauthAvailable(cfg: Pick<Config, 'publicUrl'>): boolean {
  try {
    const u = new URL(cfg.publicUrl);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Shape check for a server URL: https only (http for a loopback host only with allowLoopback),
 * no user info, no fragment, at most 2048 characters. Returns the parsed URL.
 */
export function assertServerUrl(url: string, opts: { allowLoopback: boolean }): URL {
  if (typeof url !== 'string' || !url || url.length > MAX_URL_CHARS) throw badUrl('Enter a full https:// address.');
  let u: URL;
  try { u = new URL(url); } catch { throw badUrl('Enter a full https:// address.'); }
  if (u.username || u.password) throw badUrl('The address may not contain a user name or password.');
  if (u.hash || url.includes('#')) throw badUrl('The address may not contain a # fragment.');
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && opts.allowLoopback && isLoopbackHost(u.hostname)) return u;
  throw badUrl('The address must start with https://.');
}

const blocked = new BlockList();
// IPv4
blocked.addSubnet('0.0.0.0', 8, 'ipv4');        // unspecified / "this network"
blocked.addSubnet('10.0.0.0', 8, 'ipv4');       // private
blocked.addSubnet('100.64.0.0', 10, 'ipv4');    // CGNAT
blocked.addSubnet('127.0.0.0', 8, 'ipv4');      // loopback
blocked.addSubnet('169.254.0.0', 16, 'ipv4');   // link-local (cloud metadata)
blocked.addSubnet('172.16.0.0', 12, 'ipv4');    // private
blocked.addSubnet('192.0.0.0', 24, 'ipv4');     // IETF protocol assignments
blocked.addSubnet('192.168.0.0', 16, 'ipv4');   // private
blocked.addSubnet('198.18.0.0', 15, 'ipv4');    // benchmarking
blocked.addSubnet('224.0.0.0', 3, 'ipv4');      // multicast, reserved, broadcast
// IPv6
blocked.addAddress('::', 'ipv6');               // unspecified
blocked.addAddress('::1', 'ipv6');              // loopback
blocked.addSubnet('fc00::', 7, 'ipv6');         // unique local
blocked.addSubnet('fe80::', 10, 'ipv6');        // link-local
blocked.addSubnet('ff00::', 8, 'ipv6');         // multicast
blocked.addSubnet('64:ff9b::', 96, 'ipv6');     // NAT64 (could reach private v4)
blocked.addSubnet('2001:db8::', 32, 'ipv6');    // documentation

/** True for addresses a custom server must not resolve to. */
export function isPrivateAddress(address: string): boolean {
  const a = address.replace(/^\[|\]$/g, '').toLowerCase();
  const fam = isIP(a);
  if (fam === 4) return blocked.check(a, 'ipv4');
  if (fam === 6) {
    const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a) ?? /^::(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return blocked.check(mapped[1], 'ipv4');
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
    }
    return blocked.check(a, 'ipv6');
  }
  return true; // not an address at all: refuse
}

/** Resolve the host and refuse private addresses unless allowLoopback. */
export async function assertPublicHost(hostname: string, allowLoopback: boolean): Promise<void> {
  if (allowLoopback) return;
  const host = hostname.replace(/^\[|\]$/g, '');
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try {
      addrs = (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);
    } catch {
      throw new HttpError(502, 'server_unreachable', `Could not find the server ${hostname}.`);
    }
  }
  if (!addrs.length || addrs.some(isPrivateAddress)) {
    throw badUrl('That address points at a private or local network, which is not allowed.');
  }
}

/** Full check for a custom server URL (shape and DNS). */
export async function assertCustomServerUrl(url: string, opts: { allowLoopback: boolean }): Promise<URL> {
  const u = assertServerUrl(url, opts);
  await assertPublicHost(u.hostname, opts.allowLoopback);
  return u;
}

/** Thrown by guardedFetch when a URL breaks the policy (never sent). */
export class BlockedFetchError extends Error {}

export interface FetchPolicy {
  /** Custom (unreviewed) server: DNS check and no redirects. */
  custom: boolean;
  allowLoopback: boolean;
  /** When set, every URL must share this origin (custom-server OAuth). */
  sameOrigin?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

function capBody(res: Response, maxBytes: number): Response {
  if (!res.body) return res;
  let seen = 0;
  const limited = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > maxBytes) { ctl.error(new Error('The response was too large.')); return; }
      ctl.enqueue(chunk);
    },
  }));
  const out = new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(out, 'url', { value: res.url });
  return out;
}

/**
 * fetch with the connector rules: URL policy, a timeout (15 s by default), a 2 MB body cap,
 * and for custom servers a DNS check and no redirects.
 */
export function guardedFetch(policy: FetchPolicy): FetchFn {
  const timeoutMs = policy.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = policy.maxBytes ?? MAX_BODY_BYTES;
  return async (input, init = {}) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    let u: URL;
    try { u = new URL(href); } catch { throw new BlockedFetchError('Not a URL.'); }
    if (u.username || u.password) throw new BlockedFetchError('URLs with credentials are not fetched.');
    const httpsOk = u.protocol === 'https:';
    const loopOk = u.protocol === 'http:' && policy.allowLoopback && isLoopbackHost(u.hostname);
    if (!httpsOk && !loopOk) throw new BlockedFetchError(`Refusing to fetch ${u.protocol}// for an app server.`);
    if (policy.sameOrigin && u.origin !== policy.sameOrigin) {
      throw new BlockedFetchError(`Refusing to leave ${policy.sameOrigin} for ${u.origin}.`);
    }
    if (policy.custom) {
      try { await assertPublicHost(u.hostname, policy.allowLoopback); } catch (e) {
        throw new BlockedFetchError((e as Error).message);
      }
    }
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (init.signal) signals.push(init.signal);
    const res = await fetch(u, {
      ...init,
      signal: AbortSignal.any(signals),
      ...(policy.custom ? { redirect: 'manual' as const } : {}),
    });
    return capBody(res, maxBytes);
  };
}
