// @vitest-environment jsdom
// OWNER: Slice D. Settings > Sign-in & devices against a mocked fetch
// (run: npx vitest run web/src/settings).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DevicesSection, timeAgo } from '../sections/DevicesSection';
import { sessionStore } from '../../state/session';
import type { AuthState, Device } from '../../../../shared/auth';

vi.mock('../applyPrefs', () => ({ applyPrefs: vi.fn() }));

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body?: unknown };

const NOW = Date.now();
const dev = (over: Partial<Device>): Device => ({
  id: 'd1', name: 'Firefox on Mac', method: 'password', userAgent: null, createdAt: NOW - 86_400_000,
  lastSeenAt: NOW, expiresAt: NOW + 30 * 86_400_000, current: false, ...over,
});
let devices: Device[];

beforeEach(() => {
  calls = [];
  devices = [
    dev({ id: 'here', name: 'This laptop', current: true }),
    dev({ id: 'phone', name: 'Phone', method: 'pairing', lastSeenAt: NOW - 3 * 3_600_000 }),
    dev({ id: 'old', name: 'Old tablet', method: 'magic', lastSeenAt: NOW - 5 * 86_400_000 }),
  ];
  respond = (c) => {
    if (c.url === '/api/devices' && c.method === 'GET') return { status: 200, body: { devices } };
    return { status: 404, body: { error: 'not_found', message: 'Not found' } };
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
  window.history.replaceState(null, '', '/settings/devices');
  setAuth({ hasPassword: true });
  sessionStore.patch({ status: 'signedIn', user: { id: 'u1', email: 'a@example.com', displayName: null, avatarUrl: null, createdAt: 1 } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ status: 'loading', user: null, auth: null });
});

function setAuth(a: Partial<AuthState>) {
  sessionStore.patch({ auth: { needsSetup: false, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role: 'member', hasPassword: null, ...a } });
}

describe('DevicesSection: devices', () => {
  it('lists devices with the current one marked', async () => {
    render(<DevicesSection />);
    const rows = await screen.findAllByTestId('device-row');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByTestId('device-current').textContent).toBe('This device');
    expect(rows[0].textContent).toMatch(/Signed in with a password · Active now/);
    expect(rows[1].textContent).toMatch(/Signed in with a pairing code · Last active 3 hours ago/);
    expect(rows[2].textContent).toMatch(/an email link · Last active 5 days ago/);
    expect(within(rows[1]).queryByTestId('device-current')).toBeNull();
  });

  it('signs out one device with DELETE and drops it from the list', async () => {
    const base = respond;
    respond = (c) => (c.method === 'DELETE' && c.url === '/api/devices/phone' ? { status: 204 } : base(c));
    render(<DevicesSection />);
    const rows = await screen.findAllByTestId('device-row');
    await userEvent.click(within(rows[1]).getByTestId('device-revoke'));
    await waitFor(() => expect(screen.getAllByTestId('device-row')).toHaveLength(2));
    expect(calls.find((c) => c.method === 'DELETE')).toEqual({ url: '/api/devices/phone', method: 'DELETE', body: undefined });
    expect(screen.getByRole('status').textContent).toBe('Signed out Phone.');
    expect(sessionStore.get().status).toBe('signedIn');
  });

  it('signing out this device goes to the sign-in page', async () => {
    const base = respond;
    respond = (c) => (c.method === 'DELETE' ? { status: 204 } : base(c));
    render(<DevicesSection />);
    const rows = await screen.findAllByTestId('device-row');
    await userEvent.click(within(rows[0]).getByTestId('device-revoke'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedOut'));
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/devices/here');
    expect(window.location.pathname).toBe('/signin');
  });

  it('signs out everywhere else', async () => {
    const base = respond;
    respond = (c) => (c.url === '/api/devices/revoke-others' ? { status: 200, body: { revoked: 2 } } : base(c));
    render(<DevicesSection />);
    await screen.findAllByTestId('device-row');
    await userEvent.click(screen.getByTestId('devices-revoke-others'));
    await waitFor(() => expect(screen.getAllByTestId('device-row')).toHaveLength(1));
    expect(calls.find((c) => c.method === 'POST')).toEqual({ url: '/api/devices/revoke-others', method: 'POST', body: {} });
    expect(screen.getByText('Signed out of 2 other devices.')).toBeTruthy();
    expect(screen.queryByTestId('devices-revoke-others')).toBeNull();
  });

  it('renames a device inline', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 200, body: { device: { ...devices[1], name: 'Pixel' } } } : base(c));
    render(<DevicesSection />);
    const rows = await screen.findAllByTestId('device-row');
    await userEvent.click(within(rows[1]).getByTestId('device-rename'));
    const input = screen.getByTestId('device-name-input');
    await userEvent.clear(input);
    await userEvent.type(input, 'Pixel{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('device-row')[1].textContent).toMatch(/^Pixel/));
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ url: '/api/devices/phone', method: 'PATCH', body: { name: 'Pixel' } });
  });

  it('Escape leaves the name as it was', async () => {
    render(<DevicesSection />);
    const rows = await screen.findAllByTestId('device-row');
    await userEvent.click(within(rows[1]).getByTestId('device-rename'));
    await userEvent.type(screen.getByTestId('device-name-input'), 'xyz{Escape}');
    expect(screen.queryByTestId('device-name-input')).toBeNull();
    expect(screen.getAllByTestId('device-row')[1].textContent).toMatch(/^Phone/);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
});

describe('DevicesSection: pairing code', () => {
  it('shows a large code with a countdown and the hint', async () => {
    const base = respond;
    respond = (c) => (c.url === '/api/account/pairing-code' ? { status: 200, body: { code: '48213907', expiresAt: Date.now() + 10 * 60_000 } } : base(c));
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('pair-create'));
    const display = await screen.findByTestId('pair-code-display');
    expect(display.textContent).toBe('48213907');
    expect(screen.getByTestId('pair-code-countdown').textContent).toMatch(/^Works for (10:00|9:5\d)$/);
    expect(screen.getByText(/Use a code from another device/)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')).toEqual({ url: '/api/account/pairing-code', method: 'POST', body: {} });
    expect(screen.getByTestId('pair-create').textContent).toBe('Make a new code');
  });

  it('says when the code has run out', async () => {
    const base = respond;
    respond = (c) => (c.url === '/api/account/pairing-code' ? { status: 200, body: { code: '11112222', expiresAt: Date.now() - 1000 } } : base(c));
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('pair-create'));
    expect((await screen.findByTestId('pair-code-countdown')).textContent).toBe('That code expired.');
    expect(screen.queryByTestId('pair-code-display')).toBeNull();
  });

  it('counts down as time passes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const base = respond;
      respond = (c) => (c.url === '/api/account/pairing-code' ? { status: 200, body: { code: '11112222', expiresAt: Date.now() + 65_000 } } : base(c));
      render(<DevicesSection />);
      screen.getByTestId('pair-create').click();
      await waitFor(() => expect(screen.getByTestId('pair-code-countdown').textContent).toBe('Works for 1:05'));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(screen.getByTestId('pair-code-countdown').textContent).toBe('Works for 1:00');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(screen.getByTestId('pair-code-countdown').textContent).toBe('That code expired.');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DevicesSection: password', () => {
  it('changes the password with the current one and signs out other devices', async () => {
    const base = respond;
    respond = (c) => (c.url === '/api/account/password' ? { status: 200, body: { ok: true } } : base(c));
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('password-set-open'));
    await userEvent.type(screen.getByTestId('password-set-current'), 'old password 1');
    await userEvent.type(screen.getByTestId('password-set-new'), 'a brand new password');
    await userEvent.click(screen.getByTestId('password-set-submit'));
    expect((await screen.findByTestId('password-set-message')).textContent).toMatch(/Password saved. Your other devices were signed out./);
    expect(calls.find((c) => c.method === 'PUT')).toEqual({
      url: '/api/account/password', method: 'PUT',
      body: { password: 'a brand new password', signOutOthers: true, currentPassword: 'old password 1' },
    });
    // The device list reloads to show who is left.
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/devices' && c.method === 'GET')).toHaveLength(2));
  });

  it('sets a first password without asking for a current one', async () => {
    setAuth({ hasPassword: false });
    const base = respond;
    respond = (c) => (c.url === '/api/account/password' ? { status: 200, body: { ok: true } } : base(c));
    render(<DevicesSection />);
    expect(screen.getByTestId('password-set-open').textContent).toBe('Set a password');
    await userEvent.click(screen.getByTestId('password-set-open'));
    expect(screen.queryByTestId('password-set-current')).toBeNull();
    await userEvent.type(screen.getByTestId('password-set-new'), 'a brand new password');
    await userEvent.click(screen.getByTestId('password-set-others'));
    await userEvent.click(screen.getByTestId('password-set-submit'));
    expect((await screen.findByTestId('password-set-message')).textContent).toBe('Password saved.');
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ password: 'a brand new password', signOutOthers: false });
    expect(sessionStore.get().auth?.hasPassword).toBe(true);
    expect(screen.getByTestId('password-set-open').textContent).toBe('Change password');
  });

  it('explains reauth_required and offers to sign out', async () => {
    setAuth({ hasPassword: false });
    const base = respond;
    respond = (c) => (c.url === '/api/account/password' ? { status: 403, body: { error: 'reauth_required', message: 'Sign in again.' } } : base(c));
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('password-set-open'));
    await userEvent.type(screen.getByTestId('password-set-new'), 'a brand new password');
    await userEvent.click(screen.getByTestId('password-set-submit'));
    const msg = await screen.findByTestId('password-set-message');
    expect(msg.textContent).toMatch(/Sign in again, then set a password/);
    expect(screen.getByTestId('password-set-reauth')).toBeTruthy();
  });

  it('says a wrong current password plainly', async () => {
    const base = respond;
    respond = (c) => (c.url === '/api/account/password' ? { status: 403, body: { error: 'wrong_password', message: 'Wrong.' } } : base(c));
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('password-set-open'));
    await userEvent.type(screen.getByTestId('password-set-current'), 'not it at all');
    await userEvent.type(screen.getByTestId('password-set-new'), 'a brand new password');
    await userEvent.click(screen.getByTestId('password-set-submit'));
    expect((await screen.findByRole('alert')).textContent).toBe('That isn’t your current password.');
  });

  it('checks the length before calling the server', async () => {
    render(<DevicesSection />);
    await userEvent.click(screen.getByTestId('password-set-open'));
    await userEvent.type(screen.getByTestId('password-set-current'), 'old password 1');
    await userEvent.type(screen.getByTestId('password-set-new'), 'short');
    await userEvent.click(screen.getByTestId('password-set-submit'));
    expect(screen.getByRole('alert').textContent).toBe('Use at least 12 characters.');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});

describe('timeAgo', () => {
  it('reads naturally', () => {
    expect(timeAgo(NOW - 10_000, NOW)).toBe('just now');
    expect(timeAgo(NOW - 60_000, NOW)).toBe('1 minute ago');
    expect(timeAgo(NOW - 2 * 3_600_000, NOW)).toBe('2 hours ago');
    expect(timeAgo(NOW - 86_400_000, NOW)).toBe('1 day ago');
  });
});
