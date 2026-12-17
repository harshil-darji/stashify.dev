// @vitest-environment jsdom
// OWNER: S02 auth. Sign-in page behaviour against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignIn, signOut } from '../../web/src/pages/SignIn';
import { sessionStore } from '../../web/src/state/session';
import { APP_NAME, APP_TAGLINE } from '../../shared/brand';
import type { AuthProviders } from '../../shared/api';

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body: unknown } = () => ({ status: 200, body: { ok: true } });

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 200, body: { ok: true } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
  window.history.replaceState(null, '', '/signin');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ status: 'loading', user: null });
});

function setProviders(p: Partial<AuthProviders>) {
  sessionStore.patch({ status: 'signedOut', user: null, providers: { google: false, magicLink: false, dev: false, ...p } });
}

describe('SignIn page', () => {
  it('shows the wordmark and tagline from brand.ts', () => {
    setProviders({ magicLink: true });
    render(<SignIn />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(APP_NAME);
    expect(screen.getByText(APP_TAGLINE)).toBeTruthy();
  });

  it('hides "Continue with Google" when Google is not configured', () => {
    setProviders({ magicLink: true, dev: true });
    render(<SignIn />);
    expect(screen.queryByText('Continue with Google')).toBeNull();
    expect(screen.queryByTestId('google-signin')).toBeNull();
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });

  it('shows "Continue with Google" when configured, pointing at the start route', () => {
    setProviders({ google: true, magicLink: true });
    render(<SignIn />);
    const a = screen.getByRole('link', { name: /continue with google/i }) as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/api/auth/google/start');
    expect(screen.getByRole('separator', { name: 'or' })).toBeTruthy();
  });

  it('carries the page the person was on through both flows', async () => {
    window.history.replaceState(null, '', '/n/abc?t=th1');
    setProviders({ google: true, magicLink: true });
    render(<SignIn />);
    expect(screen.getByTestId('google-signin').getAttribute('href')).toBe('/api/auth/google/start?redirectTo=%2Fn%2Fabc%3Ft%3Dth1');
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ email: 'a@example.com', redirectTo: '/n/abc?t=th1' });
  });

  it('sends a magic link and shows "check your email" with the dev link', async () => {
    setProviders({ magicLink: true });
    respond = () => ({ status: 200, body: { ok: true, devLink: 'http://localhost/api/auth/magic/verify?token=t0k' } });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), '  writer@example.com ');
    await userEvent.click(screen.getByRole('button', { name: /email me a sign-in link/i }));
    const heading = await screen.findByRole('heading', { name: 'Check your email' });
    expect(calls[0]).toMatchObject({ url: '/api/auth/magic/request', method: 'POST', body: { email: 'writer@example.com' } });
    expect(screen.getByText('writer@example.com')).toBeTruthy();
    expect(screen.getByTestId('magic-dev-link').getAttribute('href')).toBe('http://localhost/api/auth/magic/verify?token=t0k');
    expect(document.activeElement).toBe(heading);
  });

  it('shows no dev link when the server does not expose one', async () => {
    setProviders({ magicLink: true });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'prod@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    await screen.findByTestId('magic-sent');
    expect(screen.queryByTestId('magic-dev-link')).toBeNull();
  });

  it('validates the address before calling the server', async () => {
    setProviders({ magicLink: true });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    await userEvent.click(screen.getByTestId('magic-submit'));
    expect(screen.getByRole('alert').textContent).toMatch(/email address/i);
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
    expect(calls).toHaveLength(0);
  });

  it('explains a rate limit calmly and keeps the form', async () => {
    setProviders({ magicLink: true });
    respond = () => ({ status: 429, body: { error: 'rate_limited', message: 'Too many attempts.' } });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'busy@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/few minutes/);
    expect(screen.getByTestId('magic-email')).toBeTruthy();
  });

  it('a network failure says so', async () => {
    setProviders({ magicLink: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't reach the server/);
  });

  it('"Use a different email" and "Send it again" both work', async () => {
    setProviders({ magicLink: true });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'first@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    await screen.findByTestId('magic-sent');
    await userEvent.click(screen.getByRole('button', { name: 'Send it again' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ email: 'first@example.com' });
    await userEvent.click(screen.getByRole('button', { name: 'Use a different email' }));
    expect(screen.getByTestId('magic-email')).toBeTruthy();
  });

  it.each([
    ['link', /expired or was already used/],
    ['google', /Google didn't go through/],
    ['weird', /Something went wrong/],
  ])('shows a calm banner for error=%s', (code, re) => {
    setProviders({ magicLink: true });
    render(<SignIn error={code} />);
    expect(screen.getByTestId('signin-error').textContent).toMatch(re);
  });

  it('says so when no sign-in method is enabled', () => {
    setProviders({});
    render(<SignIn />);
    expect(screen.getByTestId('signin-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('magic-email')).toBeNull();
  });

  it('dev-login signs in and goes home', async () => {
    setProviders({ magicLink: true, dev: true });
    const user = { id: 'u1', email: 'dev@example.com', displayName: null, avatarUrl: null, createdAt: 1 };
    respond = (c) => (c.url === '/api/auth/dev-login' ? { status: 200, body: { user } } : { status: 404, body: {} });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('dev-login-email'), 'dev@example.com');
    await userEvent.click(screen.getByTestId('dev-login-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(calls[0]).toMatchObject({ url: '/api/auth/dev-login', method: 'POST', body: { email: 'dev@example.com' } });
    expect(sessionStore.get().user).toEqual(user);
    expect(window.location.pathname).toBe('/');
  });

  it('hides the dev form when dev-login is off', () => {
    setProviders({ magicLink: true });
    render(<SignIn />);
    expect(screen.queryByTestId('dev-login-email')).toBeNull();
  });

  it('every input has an accessible label', () => {
    setProviders({ magicLink: true, dev: true, google: true });
    render(<SignIn />);
    for (const input of Array.from(document.querySelectorAll('input'))) {
      const id = input.getAttribute('id');
      expect(id && document.querySelector(`label[for="${CSS.escape(id)}"]`)).toBeTruthy();
    }
  });
});

describe('signOut', () => {
  it('ends the server session and returns to the sign-in page', async () => {
    window.history.replaceState(null, '', '/n/abc');
    sessionStore.patch({ status: 'signedIn', user: { id: 'u', email: 'e@example.com', displayName: null, avatarUrl: null, createdAt: 1 } });
    await signOut();
    expect(calls[0]).toMatchObject({ url: '/api/auth/signout', method: 'POST' });
    expect(sessionStore.get().status).toBe('signedOut');
    expect(sessionStore.get().user).toBeNull();
    expect(window.location.pathname).toBe('/signin');
  });

  it('still signs out locally when the server is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    sessionStore.patch({ status: 'signedIn' });
    await signOut();
    expect(sessionStore.get().status).toBe('signedOut');
  });
});
