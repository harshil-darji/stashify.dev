// @vitest-environment jsdom
// OWNER: Slice D. Invite links and pairing codes on the sign-in page, against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignIn } from '../SignIn';
import { sessionStore } from '../../state/session';
import { APP_NAME } from '../../../../shared/brand';
import type { AuthProviders } from '../../../../shared/api';
import type { AuthState, InviteInfo } from '../../../../shared/auth';

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body: unknown };

const user = { id: 'u2', email: 'bo@example.com', displayName: null, avatarUrl: null, createdAt: 1 };
const goodInvite = (email: string | null): InviteInfo => ({ valid: true, email, expiresAt: Date.now() + 86_400_000 });

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 200, body: { ok: true } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ status: 'loading', user: null, auth: null });
  window.history.replaceState(null, '', '/signin');
});

function setup(p: Partial<AuthProviders> = {}, a: Partial<AuthState> = {}) {
  const auth: AuthState = { needsSetup: false, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role: null, hasPassword: null, ...a };
  sessionStore.patch({ status: 'signedOut', user: null, providers: { google: false, magicLink: false, dev: false, ...p }, auth });
}

describe('invite links', () => {
  it('prefills and locks the invited email, and creates the account with the invite', async () => {
    window.history.replaceState(null, '', '/signin?invite=tok%2B1');
    setup({ google: true });
    respond = (c) => {
      if (c.url.startsWith('/api/auth/invite')) return { status: 200, body: goodInvite('bo@example.com') };
      if (c.url === '/api/auth/password/signup') return { status: 201, body: { user } };
      return { status: 404, body: {} };
    };
    render(<SignIn />);
    expect(screen.getByTestId('invite-loading')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: `You’ve been invited to ${APP_NAME}` })).toBeTruthy();
    expect(calls[0]).toMatchObject({ url: '/api/auth/invite?token=tok%2B1', method: 'GET' });

    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.value).toBe('bo@example.com');
    expect(email.readOnly).toBe(true);
    expect(screen.getByTestId('invite-email-locked')).toBeTruthy();
    // Sign-ups are invite-only, but this invite lets them create an account.
    expect(screen.getByTestId('signup-toggle').textContent).toMatch(/have an account/i);
    expect(screen.getByTestId('google-signin').getAttribute('href')).toBe('/api/auth/google/start?invite=tok%2B1');

    await userEvent.type(screen.getByLabelText('Choose a password'), 'a long enough one');
    await userEvent.click(screen.getByTestId('signup-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    const signup = calls.find((c) => c.url === '/api/auth/password/signup');
    expect(signup?.body).toEqual({ email: 'bo@example.com', password: 'a long enough one', displayName: null, invite: 'tok+1' });
  });

  it('carries an open invite through the emailed link, with the email editable', async () => {
    window.history.replaceState(null, '', '/signin?invite=abc');
    setup({ magicLink: true });
    respond = (c) => (c.url.startsWith('/api/auth/invite') ? { status: 200, body: goodInvite(null) } : { status: 200, body: { ok: true } });
    render(<SignIn />);
    await screen.findByTestId('invite-valid');
    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.readOnly).toBe(false);
    await userEvent.type(email, 'new@example.com');
    await userEvent.click(screen.getByTestId('magic-submit'));
    await screen.findByTestId('magic-sent');
    expect(calls.find((c) => c.url === '/api/auth/magic/request')?.body).toEqual({ email: 'new@example.com', invite: 'abc' });
  });

  it('says calmly when the invite no longer works, and offers no sign-up', async () => {
    window.history.replaceState(null, '', '/signin?invite=old');
    setup({ google: true });
    respond = () => ({ status: 200, body: { valid: false, email: null, expiresAt: null } });
    render(<SignIn />);
    expect((await screen.findByTestId('invite-invalid')).textContent).toMatch(/expired or was already used/);
    expect(screen.queryByTestId('signup-toggle')).toBeNull();
    expect(screen.getByTestId('password-submit')).toBeTruthy();
    expect(screen.getByTestId('google-signin').getAttribute('href')).toBe('/api/auth/google/start');
  });
});

describe('pairing codes', () => {
  it('opens on ?pair=1 and posts the code', async () => {
    window.history.replaceState(null, '', '/signin?pair=1');
    setup();
    respond = (c) => (c.url === '/api/auth/pair/redeem' ? { status: 200, body: { user } } : { status: 404, body: {} });
    render(<SignIn />);
    const input = screen.getByTestId('pair-code') as HTMLInputElement;
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(document.activeElement).toBe(input);
    await userEvent.type(input, '1234 5678');
    expect(input.value).toBe('12345678');
    await userEvent.click(screen.getByTestId('pair-submit'));
    await waitFor(() => expect(sessionStore.get().status).toBe('signedIn'));
    expect(calls[0]).toEqual({ url: '/api/auth/pair/redeem', method: 'POST', body: { code: '12345678' } });
  });

  it('is reached from "Use a code from another device" and can go back', async () => {
    setup({ magicLink: true });
    render(<SignIn />);
    await userEvent.click(screen.getByTestId('pair-link'));
    expect(screen.getByTestId('pair-form')).toBeTruthy();
    expect(screen.queryByTestId('magic-email')).toBeNull();
    await userEvent.click(screen.getByTestId('pair-back'));
    expect(screen.getByTestId('magic-email')).toBeTruthy();
  });

  it('wants all eight digits, then explains a code that did not work', async () => {
    window.history.replaceState(null, '', '/signin?pair=1');
    setup();
    respond = () => ({ status: 400, body: { error: 'bad_code', message: 'Bad code.' } });
    render(<SignIn />);
    await userEvent.type(screen.getByTestId('pair-code'), '123');
    await userEvent.click(screen.getByTestId('pair-submit'));
    expect(screen.getByRole('alert').textContent).toBe('Enter all 8 digits.');
    expect(calls).toHaveLength(0);
    await userEvent.type(screen.getByTestId('pair-code'), '45678');
    await userEvent.click(screen.getByTestId('pair-submit'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/didn’t work/);
    expect(sessionStore.get().status).toBe('signedOut');
  });
});
