import { describe, it, expect } from 'vitest';
import { normalizeUserUrl, safeUrl, urlHost } from '../../shared/url';

describe('safeUrl', () => {
  it('lets http, https and mailto through, trimmed', () => {
    expect(safeUrl('https://example.org/a?b=1#c')).toBe('https://example.org/a?b=1#c');
    expect(safeUrl('  http://example.org  ')).toBe('http://example.org');
    expect(safeUrl('HTTPS://Example.org/X')).toBe('HTTPS://Example.org/X');
    expect(safeUrl('mailto:someone@example.org')).toBe('mailto:someone@example.org');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\u0000javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://example.org/file',
    'tel:+15551234567',
    'blob:https://example.org/1',
    '/settings',
    '//evil.example',
    '#top',
    'example.org',
    'http:example.org',
    'https://user:pw@example.org',
    'https://user@example.org',
    'mailto:',
    '',
    '   ',
  ])('refuses %j', (raw) => {
    expect(safeUrl(raw)).toBeNull();
  });

  it('refuses anything that is not a string, and absurdly long URLs', () => {
    expect(safeUrl(null)).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
    expect(safeUrl(42)).toBeNull();
    expect(safeUrl({ href: 'https://example.org' })).toBeNull();
    expect(safeUrl(`https://example.org/${'a'.repeat(5000)}`)).toBeNull();
  });
});

describe('normalizeUserUrl', () => {
  it('completes bare domains and email addresses', () => {
    expect(normalizeUserUrl('example.com/x')).toBe('https://example.com/x');
    expect(normalizeUserUrl('www.example.com')).toBe('https://www.example.com');
    expect(normalizeUserUrl('example.com:8080/x')).toBe('https://example.com:8080/x');
    expect(normalizeUserUrl('someone@example.org')).toBe('mailto:someone@example.org');
    expect(normalizeUserUrl(' https://a.b ')).toBe('https://a.b');
    expect(normalizeUserUrl('mailto:a@b.c')).toBe('mailto:a@b.c');
  });

  it('refuses script, data and relative targets, and words', () => {
    for (const raw of ['javascript:alert(1)', 'data:text/html,x', '/settings', '#x', './x', 'hello', 'two words.com', '', '  ']) {
      expect(normalizeUserUrl(raw), raw).toBeNull();
    }
  });
});

describe('urlHost', () => {
  it('shows the host without www', () => {
    expect(urlHost('https://www.example.org/a')).toBe('example.org');
    expect(urlHost('not a url')).toBe('not a url');
  });
});
