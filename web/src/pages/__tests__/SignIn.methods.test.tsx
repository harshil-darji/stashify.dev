// @vitest-environment jsdom
// OWNER: Slice D. Owner setup, password sign-in, account creation and the error copy,
// against a mocked fetch (run: npx vitest run web/src/pages).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignIn } from '../SignIn';
import { sessionStore } from '../../state/session';
import { APP_NAME } from '../../../../shared/brand';
import type { AuthProviders } from '../../../../shared/api';
import type { AuthState } from '../../../../shared/auth';

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body: unknown };

const user = { id: 'u1', email: 'ada@example.com', displayName: 'Ada', avatarUrl: null, createdAt: 1 };

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 200, body: { ok: true } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(r.status === 204 ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
  window.history.replaceState(null, '', '/signin');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ status: 'loading', user: null, auth: null });
});

function authState(over: Partial<AuthState> = {}): AuthState {
  return { needsSetup: false, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role: null, hasPassword: null, ...over };
}
function setup(p: Partial<AuthProviders> = {}, a: Partial<AuthState> = {}) {
  sessionStore.patch({ status: 'signedOut', user: null, providers: { google: false, magicLink: false, dev: false, ...p }, auth: authState(a) });
}
const posts = () => calls.filter((c) => c.method !== 'GET');

describe('owner setup', () => {
  it('renders the setup card when no account exists yet', () => {
    setup({}, { needsSetup: true });
    render(<SignIn />);
    expect(screen.getByTestId('owner-setup')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: `Set up ${APP_NAME}` })).toBeTruthy();
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(screen.getByLabelText('Email address')).toBeTruthy();
    expect(screen.getByLabelText('Choose a password')).toBeTruthy();
    expect(screen.queryByLabelText('Setup code')).toBeNull();
    // No sign-in methods to show yet, and no "unavailable" note either.
    expect(screen.queryByTestId('password-submit')).toBeNull();
    expect(screen.queryByTestId('signin-unavailable')).toBeNull();
    expect(screen.queryByTestId('pair-link')).toBeNull();
  });

  it('creates the owner and signs in', async () => {
    setup({}, { needsSetup: true, setupNeedsToken: true });
    respond = (c) => (c.url === '/api/auth/setup' ? { status: 201, body: { user } } : { status: 200, body: { user, providers: { google: false, magicLink: false, dev: false }, auth: authState({ role: 'owner', hasPassword: true }) } });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('setup-name'), 'Ada');
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.type(screen.getByTestId('setup-password'), 'correct horse battery');
    await userEvent.type(screen.getByLabelText('Setup code'), 'tok-123');
    await userEvent.click(screen.getByTestId('setup-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(posts()[0]).toEqual({
      url: '/api/auth/setup', method: 'POST',
      body: { email: 'ada@example.com', password: 'correct horse battery', displayName: 'Ada', setupToken: 'tok-123' },
    });
    expect(sessionStore.get().user).toEqual(user);
    expect(window.location.pathname).toBe('/');
    await waitFor(() => expect(sessionStore.get().auth?.role).toBe('owner'));
  });

  it('checks the password length before calling the server', async () => {
    setup({}, { needsSetup: true });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.type(screen.getByTestId('setup-password'), 'short');
    await userEvent.click(screen.getByTestId('setup-submit'));
    expect(screen.getByRole('alert').textContent).toMatch(/at least 12 characters/i);
    expect(screen.getByTestId('setup-password').getAttribute('aria-invalid')).toBe('true');
    expect(calls).toHaveLength(0);
  });

  it('lets the owner skip the password when the server allows it', async () => {
    setup({}, { needsSetup: true, passwordOptional: true });
    respond = (c) => (c.url === '/api/auth/setup' ? { status: 201, body: { user } } : { status: 200, body: { user, providers: { google: false, magicLink: false, dev: false }, auth: authState({ role: 'owner', hasPassword: false, autoSignIn: false, signInMode: 'home' }) } });
    render(<SignIn />);
    expect(screen.getByLabelText('Choose a password (optional)')).toBeTruthy();
    expect(screen.getByTestId('setup-password-hint').textContent).toBe('Optional. Without one, this computer and your home network sign you in automatically.');
    expect(screen.getByTestId('setup-password').hasAttribute('required')).toBe(false);
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.click(screen.getByTestId('setup-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(posts()[0]).toEqual({ url: '/api/auth/setup', method: 'POST', body: { email: 'ada@example.com', displayName: null } });
  });

  it('still checks a password that is typed when it is optional', async () => {
    setup({}, { needsSetup: true, passwordOptional: true });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.type(screen.getByTestId('setup-password'), 'short');
    await userEvent.click(screen.getByTestId('setup-submit'));
    expect(screen.getByRole('alert').textContent).toMatch(/at least 12 characters/i);
    expect(calls).toHaveLength(0);
  });

  it('asks for a password when it is not optional', () => {
    setup({}, { needsSetup: true, passwordOptional: false });
    render(<SignIn />);
    expect(screen.getByTestId('setup-password').hasAttribute('required')).toBe(true);
    expect(screen.getByTestId('setup-password-hint').textContent).toMatch(/At least 12 characters/);
  });

  it('keeps the email-link form below it, with a single "Email" field', () => {
    setup({ magicLink: true, dev: true }, { needsSetup: true });
    render(<SignIn />);
    expect(screen.getByTestId('owner-setup')).toBeTruthy();
    expect(screen.getByTestId('magic-email')).toBeTruthy();
    expect(screen.getAllByLabelText('Email', { exact: true })).toHaveLength(1);
    expect(screen.queryByTestId('password-input')).toBeNull();
    expect(screen.getByTestId('dev-login-email')).toBeTruthy();
  });

  it('switches to sign-in when someone else set it up first', async () => {
    setup({}, { needsSetup: true });
    respond = (c) => (c.url === '/api/auth/setup'
      ? { status: 409, body: { error: 'already_set_up', message: 'Already set up.' } }
      : { status: 200, body: { user: null, providers: { google: false, magicLink: false, dev: false }, auth: authState() } });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.type(screen.getByTestId('setup-password'), 'correct horse battery');
    await userEvent.click(screen.getByTestId('setup-submit'));
    expect((await screen.findByTestId('signin-notice')).textContent).toMatch(/already has an owner/);
    await screen.findByTestId('password-submit');
    expect(screen.queryByTestId('owner-setup')).toBeNull();
  });

  it('says so when the setup code is wrong', async () => {
    setup({}, { needsSetup: true, setupNeedsToken: true });
    respond = () => ({ status: 403, body: { error: 'setup_token', message: 'Wrong token.' } });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('setup-email'), 'ada@example.com');
    await userEvent.type(screen.getByTestId('setup-password'), 'correct horse battery');
    await userEvent.type(screen.getByTestId('setup-token'), 'nope');
    await userEvent.click(screen.getByTestId('setup-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/setup code isn’t right/);
    expect(screen.getByTestId('setup-token').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('password sign-in', () => {
  it('shows email and password with "Sign in" even without other methods', () => {
    setup();
    render(<SignIn />);
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByTestId('password-submit').textContent).toBe('Sign in');
    expect(screen.queryByTestId('magic-submit')).toBeNull();
    expect(screen.queryByTestId('signin-unavailable')).toBeNull();
  });

  it('signs in with a password', async () => {
    setup({ magicLink: true });
    respond = (c) => (c.url === '/api/auth/password/signin' ? { status: 200, body: { user } } : { status: 404, body: {} });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'my long password');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(calls[0]).toEqual({ url: '/api/auth/password/signin', method: 'POST', body: { email: 'ada@example.com', password: 'my long password' } });
  });

  it('asks for the password instead of guessing', async () => {
    setup({ magicLink: true });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.click(screen.getByTestId('password-submit'));
    expect(screen.getByRole('alert').textContent).toMatch(/enter your password, or have a sign-in link emailed/i);
    expect(calls).toHaveLength(0);
  });

  it('still emails a link from the same email field', async () => {
    setup({ magicLink: true });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    await screen.findByTestId('magic-sent');
    expect(calls[0]).toMatchObject({ url: '/api/auth/magic/request', body: { email: 'ada@example.com' } });
  });

  it('explains a lockout calmly, in minutes', async () => {
    setup();
    respond = () => ({ status: 429, body: { error: 'locked', message: 'Locked.', retryAfterMs: 150_000 } });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong password!');
    await userEvent.click(screen.getByTestId('password-submit'));
    expect((await screen.findByRole('alert')).textContent).toBe('Too many tries. Try again in 3 minutes.');
    expect(screen.getByTestId('password-submit')).toBeTruthy();
  });

  it('says a wrong password plainly', async () => {
    setup();
    respond = () => ({ status: 401, body: { error: 'bad_credentials', message: 'Bad.' } });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong password!');
    await userEvent.click(screen.getByTestId('password-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/email and password don’t match/);
  });

  it('shows the invite-only banner for error=closed', () => {
    setup();
    render(<SignIn error="closed" />);
    expect(screen.getByTestId('signin-error').textContent).toBe('This notebook is invite-only. Ask its owner for an invite link.');
  });
});

describe('creating an account', () => {
  it('offers "Create an account" only while sign-ups are open', () => {
    setup({}, { signups: 'invite' });
    render(<SignIn />);
    expect(screen.queryByTestId('signup-toggle')).toBeNull();
    cleanup();
    setup({}, { signups: 'open' });
    render(<SignIn />);
    expect(screen.getByTestId('signup-toggle')).toBeTruthy();
  });

  it('creates an account with name, email and password', async () => {
    setup({}, { signups: 'open' });
    respond = (c) => (c.url === '/api/auth/password/signup' ? { status: 201, body: { user } } : { status: 404, body: {} });
    render(<SignIn />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.click(screen.getByTestId('signup-toggle'));
    // The typed email survives the switch.
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ada@example.com');
    await userEvent.type(screen.getByTestId('signup-name'), 'Ada');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'a long enough one');
    await userEvent.click(screen.getByTestId('signup-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(calls[0]).toEqual({
      url: '/api/auth/password/signup', method: 'POST',
      body: { email: 'ada@example.com', password: 'a long enough one', displayName: 'Ada' },
    });
  });

  it('refuses a short password before calling the server', async () => {
    setup({}, { signups: 'open' });
    render(<SignIn />);
    await userEvent.click(screen.getByTestId('signup-toggle'));
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'too short');
    await userEvent.click(screen.getByTestId('signup-submit'));
    expect(screen.getByRole('alert').textContent).toMatch(/at least 12 characters/i);
    expect(calls).toHaveLength(0);
  });

  it('explains an existing account', async () => {
    setup({}, { signups: 'open' });
    respond = () => ({ status: 409, body: { error: 'account_exists', message: 'Exists.' } });
    render(<SignIn />);
    await userEvent.click(screen.getByTestId('signup-toggle'));
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'a long enough one');
    await userEvent.click(screen.getByTestId('signup-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/already an account/);
  });
});
