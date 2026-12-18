// OWNER: Slice A (auth server). Address classification for automatic sign-in: every home range,
// IPv4-mapped IPv6, garbage input, forwarding headers (fail closed without TRUST_PROXY) and the
// Host allowlist against DNS rebinding.
import { describe, it, expect } from 'vitest';
import {
  addressKind, isHomeAddress, isHomeRequest, homeClientAddress, hasForwardingHeaders, forwardedFor,
  forwardedChain, hostnameOf, isTrustedHost, FORWARDING_HEADERS,
} from '../../server/auth/home';

describe('addressKind', () => {
  it.each([
    ['127.0.0.1', 'loopback'], ['127.255.255.254', 'loopback'], ['127.1.2.3', 'loopback'],
    ['10.0.0.1', 'private'], ['10.255.255.255', 'private'],
    ['172.16.0.1', 'private'], ['172.31.255.255', 'private'],
    ['192.168.0.1', 'private'], ['192.168.255.255', 'private'],
    ['100.64.0.1', 'cgnat'], ['100.127.255.255', 'cgnat'], ['100.101.102.103', 'cgnat'],
    ['::1', 'loopback'], ['0:0:0:0:0:0:0:1', 'loopback'], ['[::1]', 'loopback'],
    ['fc00::1', 'unique-local'], ['fd12:3456:789a::1', 'unique-local'], ['fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'unique-local'],
    ['fe80::1', 'link-local'], ['fe80::1%eth0', 'link-local'], ['febf::1', 'link-local'], ['FE80::ABCD', 'link-local'],
  ])('%s is %s', (addr, kind) => {
    expect(addressKind(addr)).toBe(kind);
    expect(isHomeAddress(addr)).toBe(true);
  });

  it.each([
    ['::ffff:127.0.0.1', 'loopback'], ['::ffff:10.1.2.3', 'private'], ['::ffff:172.20.0.1', 'private'],
    ['::ffff:192.168.1.50', 'private'], ['::ffff:100.100.100.100', 'cgnat'],
    ['::ffff:7f00:1', 'loopback'], ['::ffff:c0a8:0132', 'private'], ['0:0:0:0:0:ffff:a01:203', 'private'],
    ['[::ffff:192.168.1.1]', 'private'],
  ])('IPv4-mapped %s is %s', (addr, kind) => {
    expect(addressKind(addr)).toBe(kind);
  });

  it.each([
    '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '192.167.255.255', '11.0.0.1', '9.255.255.255',
    '100.63.255.255', '100.128.0.1', '128.0.0.1', '126.255.255.255', '0.0.0.0', '255.255.255.255', '169.254.1.1',
    '::ffff:8.8.8.8', '::ffff:808:808', '::ffff:ac20:1', '2001:db8::1', '2606:4700::1111', '::', '::2', 'fec0::1', 'fe7f::1',
    'fbff::1', 'ff02::1', '::127.0.0.1', '64:ff9b::7f00:1', '::ffff:1:127.0.0.1',
  ])('%s is not home', (addr) => {
    expect(addressKind(addr)).toBeNull();
    expect(isHomeAddress(addr)).toBe(false);
  });

  it.each([
    undefined, null, 42, {}, [], '', ' ', 'localhost', 'unknown', '127.0.0.1.evil.com', '127.0.0', '127.0.0.1.1', '127.0.0.256',
    '0127.0.0.1', '0x7f.0.0.1', '2130706433', '127.0.0.1:80', '[127.0.0.1]', '::1::', 'fe80::1%', 'fe80:::1', '::ffff:999.0.0.1',
    '192.168.1.1/24', '10.0.0.1, 8.8.8.8', 'x'.repeat(500), '1'.repeat(101),
  ])('garbage %j is not home', (addr) => {
    expect(isHomeAddress(addr)).toBe(false);
  });
});

const req = (remoteAddress: string | undefined, headers: Record<string, string | string[]> = {}) => ({ remoteAddress, headers });

describe('isHomeRequest', () => {
  it('judges the TCP peer when there are no forwarding headers', () => {
    expect(isHomeRequest(req('127.0.0.1'), false)).toBe(true);
    expect(isHomeRequest(req('::ffff:192.168.1.20'), false)).toBe(true);
    expect(isHomeRequest(req('100.90.1.2'), false)).toBe(true);
    expect(isHomeRequest(req('203.0.113.9'), false)).toBe(false);
    expect(isHomeRequest(req(undefined), false)).toBe(false);
    expect(isHomeRequest(req(''), false)).toBe(false);
  });

  it('treats any forwarding header as not home without TRUST_PROXY, even a home address', () => {
    for (const h of FORWARDING_HEADERS) {
      const value = h === 'forwarded' ? 'for=127.0.0.1' : '127.0.0.1';
      expect(isHomeRequest(req('127.0.0.1', { [h]: value }), false)).toBe(false);
      expect(isHomeRequest(req('127.0.0.1', { [h]: '' }), false)).toBe(false);
    }
  });

  it('with TRUST_PROXY uses the left-most forwarded address', () => {
    expect(homeClientAddress(req('127.0.0.1', { 'x-forwarded-for': '192.168.1.7' }), true)).toBe('192.168.1.7');
    expect(homeClientAddress(req('127.0.0.1', { 'x-forwarded-for': '192.168.1.7, 10.0.0.2' }), true)).toBe('192.168.1.7');
    expect(homeClientAddress(req('::1', { forwarded: 'for="[fd00::5]:1234";proto=https' }), true)).toBe('fd00::5');
    expect(homeClientAddress(req('::1', { forwarded: 'For=192.168.0.9:4711, for=10.0.0.1' }), true)).toBe('192.168.0.9');
    expect(isHomeRequest(req('127.0.0.1', { 'x-forwarded-for': '8.8.8.8' }), true)).toBe(false);
    expect(isHomeRequest(req('127.0.0.1', { forwarded: 'for=198.51.100.4' }), true)).toBe(false);
  });

  it('with TRUST_PROXY still fails closed', () => {
    // A client claiming a home address in front of a proxy that appends its real one.
    expect(isHomeRequest(req('127.0.0.1', { 'x-forwarded-for': '192.168.1.7, 203.0.113.50' }), true)).toBe(false);
    // Any other client header must agree too.
    expect(isHomeRequest(req('127.0.0.1', { 'x-forwarded-for': '192.168.1.7', 'cf-connecting-ip': '198.51.100.1' }), true)).toBe(false);
    // Unreadable or empty values.
    for (const v of ['', 'unknown', '_hidden', 'garbage, 10.0.0.1']) {
      expect(isHomeRequest(req('127.0.0.1', { 'x-forwarded-for': v }), true)).toBe(false);
    }
    expect(isHomeRequest(req('127.0.0.1', { forwarded: 'proto=https;by=10.0.0.1' }), true)).toBe(false);
    expect(isHomeRequest(req('127.0.0.1', { forwarded: 'for=unknown' }), true)).toBe(false);
    // The proxy itself must be at home.
    expect(isHomeRequest(req('203.0.113.1', { 'x-forwarded-for': '192.168.1.7' }), true)).toBe(false);
    // X-Real-IP alone counts as the client.
    expect(isHomeRequest(req('127.0.0.1', { 'x-real-ip': '10.1.1.1' }), true)).toBe(true);
    expect(isHomeRequest(req('127.0.0.1', { 'x-real-ip': '8.8.4.4' }), true)).toBe(false);
  });

  it('parses Forwarded for= values', () => {
    expect(forwardedFor('for=192.0.2.60;proto=http;by=203.0.113.43')).toEqual(['192.0.2.60']);
    expect(forwardedFor('for="[2001:db8:cafe::17]:4711"')).toEqual(['2001:db8:cafe::17']);
    expect(forwardedFor('for=192.0.2.43, for=198.51.100.17')).toEqual(['192.0.2.43', '198.51.100.17']);
    expect(forwardedFor('proto=https')).toEqual([]);
    expect(forwardedChain({ 'x-forwarded-for': '10.0.0.1:5555, [::1]:80' })).toEqual(['10.0.0.1', '::1']);
    expect(hasForwardingHeaders({})).toBe(false);
    expect(hasForwardingHeaders({ 'x-client-ip': '1.2.3.4' })).toBe(true);
  });
});

describe('Host allowlist', () => {
  const rules = { publicUrl: 'https://notes.example.org', trustedHosts: ['writer.example.net'] };

  it('normalizes Host values', () => {
    expect(hostnameOf('LocalHost:5173')).toBe('localhost');
    expect(hostnameOf('[::1]:8787')).toBe('::1');
    expect(hostnameOf('notes.example.org.')).toBe('notes.example.org');
    for (const bad of [undefined, '', ':80', 'a b', 'host:port', '[::1', '[::1]x', '[nope]', 'evil.com/x', 'ev_il.com', '-a.com']) {
      expect(hostnameOf(bad)).toBeNull();
    }
  });

  it.each([
    'localhost', 'localhost:8787', '127.0.0.1:8787', '127.9.9.9', '[::1]:8787', '10.0.0.4', '192.168.1.10:8787', '172.16.5.5',
    '100.100.1.1', '[fd00::1]', '[fe80::1]', 'nas.local', 'box.lan', 'laptop.home.arpa', 'pi.tailnet-1234.ts.net:443',
    'notes.example.org', 'NOTES.example.org:443', 'writer.example.net',
  ])('trusts %s', (host) => {
    expect(isTrustedHost(host, rules)).toBe(true);
  });

  it.each([
    undefined, '', 'evil.com', 'localhost.evil.com', 'local', '.local', 'lan', 'ts.net', 'evil-local', 'evilts.net',
    '8.8.8.8', '[2001:db8::1]', 'notes.example.org.evil.com', 'example.org', 'sub.writer.example.net', '127.0.0.1.nip.io',
    '[::ffff:8.8.8.8]',
  ])('does not trust %j', (host) => {
    expect(isTrustedHost(host, rules)).toBe(false);
  });

  it('trusts a public IP only when it is the public URL or listed', () => {
    expect(isTrustedHost('203.0.113.5:8787', { publicUrl: 'http://203.0.113.5:8787', trustedHosts: [] })).toBe(true);
    expect(isTrustedHost('203.0.113.5', { publicUrl: 'http://localhost:8787', trustedHosts: ['203.0.113.5'] })).toBe(true);
    expect(isTrustedHost('203.0.113.6', { publicUrl: 'http://203.0.113.5:8787', trustedHosts: [] })).toBe(false);
  });
});
