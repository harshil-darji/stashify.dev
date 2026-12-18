// OWNER: Slice A (auth server). Is a request coming from "home" (this computer or the home
// network), and does its Host header name a place we trust? Used by automatic sign-in
// (server/auth/autoSignIn.ts). Everything here fails closed: an address or header we can't
// parse, or one we aren't sure about, counts as "not home".
//
// Home addresses (the TCP peer, or with TRUST_PROXY the client a proxy reports):
//   IPv4 loopback 127.0.0.0/8, RFC 1918 10/8, 172.16/12, 192.168/16, CGNAT 100.64/10 (Tailscale);
//   IPv6 loopback ::1, unique local fc00::/7, link-local fe80::/10;
//   and the same IPv4 ranges written as IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:XXXX:XXXX).
import { isIPv4, isIPv6 } from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';

/** Headers a reverse proxy, tunnel or CDN adds to say who the real client is. */
export const FORWARDING_HEADERS = [
  'x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'fly-client-ip', 'x-client-ip',
] as const;

export type AddressKind = 'loopback' | 'private' | 'cgnat' | 'unique-local' | 'link-local';

function v4Bytes(s: string): number[] | null {
  if (!isIPv4(s)) return null;
  const parts = s.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}

/** The 16 bytes of a valid IPv6 address (no zone, no brackets), else null. */
function v6Bytes(s: string): number[] | null {
  if (!isIPv6(s)) return null;
  let text = s;
  const tail: number[] = [];
  // An embedded dotted IPv4 tail (::ffff:1.2.3.4) is the last 32 bits.
  const lastColon = text.lastIndexOf(':');
  if (text.slice(lastColon + 1).includes('.')) {
    const v4 = v4Bytes(text.slice(lastColon + 1));
    if (!v4) return null;
    tail.push(...v4);
    text = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === '' ? [] : h.split(':'));
  const head = groups(halves[0]);
  const rest = halves.length === 2 ? groups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const all = [...head, ...Array(missing).fill('0'), ...rest];
  if (all.length !== 8) return null;
  const bytes: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

function kindOfV4(b: number[]): AddressKind | null {
  if (b[0] === 127) return 'loopback';
  if (b[0] === 10) return 'private';
  if (b[0] === 172 && b[1] >= 16 && b[1] <= 31) return 'private';
  if (b[0] === 192 && b[1] === 168) return 'private';
  if (b[0] === 100 && b[1] >= 64 && b[1] <= 127) return 'cgnat';
  return null;
}

/** Strip [brackets] and an IPv6 zone (%eth0); trims spaces. Returns '' for non-strings. */
function bare(input: unknown): string {
  if (typeof input !== 'string' || input.length > 100) return '';
  let s = input.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
    if (!s.includes(':')) return ''; // only IPv6 goes in brackets
  }
  const zone = s.indexOf('%');
  if (zone >= 0) {
    // A zone (fe80::1%eth0) only follows an IPv6 address and is never empty.
    if (zone === 0 || zone === s.length - 1 || !s.includes(':')) return '';
    s = s.slice(0, zone);
  }
  return s;
}

/** Which home range `address` falls in, or null for any other address and for garbage. */
export function addressKind(address: unknown): AddressKind | null {
  const s = bare(address);
  if (!s) return null;
  const v4 = v4Bytes(s);
  if (v4) return kindOfV4(v4);
  const b = v6Bytes(s);
  if (!b) return null;
  // IPv4-mapped (::ffff:a.b.c.d): judge the IPv4 address inside.
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return kindOfV4(b.slice(12));
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return 'loopback';
  if ((b[0] & 0xfe) === 0xfc) return 'unique-local';
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'link-local';
  return null;
}

/** True when `address` is loopback or on a home network (see the ranges above). */
export function isHomeAddress(address: unknown): boolean {
  return addressKind(address) !== null;
}

const headerValues = (headers: IncomingHttpHeaders, name: string): string[] => {
  const v = headers[name];
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [String(v)];
};

/** True when any proxy or tunnel header is present (even an empty one). */
export function hasForwardingHeaders(headers: IncomingHttpHeaders): boolean {
  return FORWARDING_HEADERS.some((h) => headers[h] !== undefined);
}

/** The `for=` addresses of a Forwarded header (RFC 7239), in order. Unparseable entries give ''. */
export function forwardedFor(value: string): string[] {
  const out: string[] = [];
  for (const element of value.split(',')) {
    for (const pair of element.split(';')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      if (pair.slice(0, eq).trim().toLowerCase() !== 'for') continue;
      let v = pair.slice(eq + 1).trim();
      if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
      out.push(stripPort(v));
    }
  }
  return out;
}

/** "1.2.3.4:5678" → "1.2.3.4", "[::1]:80" → "::1"; anything else unchanged. */
function stripPort(v: string): string {
  const s = v.trim();
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    return end > 0 ? s.slice(1, end) : '';
  }
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(s);
  return m ? m[1] : s;
}

/**
 * Every client address the proxy headers name, left-most (the original client) first.
 * Empty when the headers name none we can read.
 */
export function forwardedChain(headers: IncomingHttpHeaders): string[] {
  const out: string[] = [];
  for (const v of headerValues(headers, 'x-forwarded-for')) out.push(...v.split(',').map(stripPort));
  for (const v of headerValues(headers, 'forwarded')) out.push(...forwardedFor(v));
  for (const h of FORWARDING_HEADERS) {
    if (h === 'x-forwarded-for' || h === 'forwarded') continue;
    for (const v of headerValues(headers, h)) out.push(stripPort(v));
  }
  return out;
}

export interface HomeRequest {
  /** req.socket.remoteAddress: the TCP peer. */
  remoteAddress: string | undefined;
  headers: IncomingHttpHeaders;
}

/** The address automatic sign-in judges a request by, or null when it can't trust one. */
export function homeClientAddress(r: HomeRequest, trustProxy: boolean): string | null {
  const peer = bare(r.remoteAddress);
  if (!peer || !isHomeAddress(peer)) return null;
  if (!hasForwardingHeaders(r.headers)) return peer;
  // A proxy or tunnel on this machine makes every visitor look local, so without TRUST_PROXY
  // any forwarding header means "we can't tell where this came from".
  if (!trustProxy) return null;
  const chain = forwardedChain(r.headers);
  if (chain.length === 0) return null;
  // The left-most address is the client. Every hop must also be at home, so a client can't
  // claim a home address in front of a proxy that appends its real, public one.
  if (!chain.every(isHomeAddress)) return null;
  return bare(chain[0]);
}

/** True when the request comes from this computer or the home network. */
export function isHomeRequest(r: HomeRequest, trustProxy: boolean): boolean {
  return homeClientAddress(r, trustProxy) !== null;
}

// ---------------------------------------------------------------- Host header (DNS rebinding)

/** The hostname of a Host header value, lower-cased, without port or trailing dot; null when malformed. */
export function hostnameOf(host: unknown): string | null {
  if (typeof host !== 'string') return null;
  const s = host.trim().toLowerCase();
  if (!s || s.length > 260) return null;
  let name: string;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    const after = s.slice(end + 1);
    if (after && !/^:\d{1,5}$/.test(after)) return null;
    name = s.slice(1, end);
    return isIPv6(name) ? name : null;
  }
  const colon = s.indexOf(':');
  if (colon >= 0) {
    if (!/^:\d{1,5}$/.test(s.slice(colon))) return null;
    name = s.slice(0, colon);
  } else {
    name = s;
  }
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(name)) return null;
  return name;
}

const HOME_SUFFIXES = ['.local', '.lan', '.home.arpa', '.ts.net'];

export interface HostRules {
  /** PUBLIC_URL: its host is always trusted. */
  publicUrl: string;
  /** SIGN_IN_TRUSTED_HOSTS, already normalized by hostnameOf. */
  trustedHosts: readonly string[];
}

/**
 * True when the Host header names this computer, a home address or name, the app's own public
 * address or a host the operator listed. Anything else may be a DNS-rebinding page.
 */
export function isTrustedHost(host: unknown, rules: HostRules): boolean {
  const name = hostnameOf(host);
  if (!name) return false;
  if (name === 'localhost') return true;
  if ((isIPv4(name) || isIPv6(name)) && isHomeAddress(name)) return true;
  if (!isIPv4(name) && !isIPv6(name) && HOME_SUFFIXES.some((suffix) => name.endsWith(suffix) && name.length > suffix.length)) return true;
  let publicHost: string | null = null;
  try { publicHost = hostnameOf(new URL(rules.publicUrl).host); } catch { publicHost = null; }
  if (publicHost && name === publicHost) return true;
  return rules.trustedHosts.includes(name);
}
