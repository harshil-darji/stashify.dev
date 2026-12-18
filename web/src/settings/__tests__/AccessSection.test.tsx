// @vitest-environment jsdom
// OWNER: Slice D. Settings > People & access against a mocked fetch
// (run: npx vitest run web/src/settings).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccessSection } from '../sections/AccessSection';
import { sessionStore } from '../../state/session';
import type { AccessSettings, AuthState, InviteSummary } from '../../../../shared/auth';

vi.mock('../applyPrefs', () => ({ applyPrefs: vi.fn() }));

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body?: unknown };
let access: AccessSettings;

const NOW = Date.now();
const invite = (over: Partial<InviteSummary>): InviteSummary => ({
  id: 'i1', email: null, createdAt: NOW - 3_600_000, expiresAt: NOW + 3 * 86_400_000, usedAt: null, usedByEmail: null, ...over,
});
const SECRET = 'GOCSPX-super-secret-value';

function baseAccess(over: Partial<AccessSettings> = {}): AccessSettings {
  return {
    signups: 'invite',
    storedSignups: 'invite',
    signupsForcedOpen: false,
    google: { source: null, clientId: null, hasSecret: false, redirectUri: 'https://notes.example.com/api/auth/google/callback' },
    invites: [
      invite({ id: 'i1', email: 'bo@example.com' }),
      invite({ id: 'i2', email: null, expiresAt: NOW + 5 * 3_600_000 }),
      invite({ id: 'used', email: 'cy@example.com', usedAt: NOW - 1000, usedByEmail: 'cy@example.com' }),
      invite({ id: 'gone', expiresAt: NOW - 1000 }),
    ],
    members: [
      { id: 'u1', email: 'ada@example.com', displayName: 'Ada', role: 'owner', createdAt: NOW - 10 * 86_400_000, hasPassword: true },
      { id: 'u2', email: 'cy@example.com', displayName: null, role: 'member', createdAt: NOW - 1000, hasPassword: false },
    ],
    signIn: { mode: 'always', stored: 'always', fromEnv: false, ownerHasPassword: true, ownerOtherWayIn: false },
    ...over,
  };
}

beforeEach(() => {
  calls = [];
  access = baseAccess();
  respond = (c) => {
    if (c.url === '/api/admin/access' && c.method === 'GET') return { status: 200, body: access };
    if (c.url === '/api/auth/me') return { status: 200, body: { user: null, providers: { google: false, magicLink: false, dev: false }, auth: sessionStore.get().auth } };
    return { status: 404, body: { error: 'not_found', message: 'Not found' } };
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }));
  setRole('owner');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStore.patch({ auth: null });
});

function setRole(role: AuthState['role']) {
  sessionStore.patch({ auth: { needsSetup: false, setupNeedsToken: false, signups: 'invite', password: true, pairing: true, role, hasPassword: true } });
}
const writes = () => calls.filter((c) => c.method !== 'GET');

describe('AccessSection for members', () => {
  it('shows a note and no forms, without asking the server', () => {
    setRole('member');
    render(<AccessSection />);
    expect(screen.getByTestId('access-owner-only').textContent).toBe('Only the owner can change who can sign in.');
    expect(screen.queryByTestId('invite-create')).toBeNull();
    expect(screen.queryByTestId('google-client-secret')).toBeNull();
    expect(document.querySelectorAll('input')).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('shows the same note when the server says owner_only', async () => {
    setRole(null);
    respond = () => ({ status: 403, body: { error: 'owner_only', message: 'Owner only.' } });
    render(<AccessSection />);
    expect(await screen.findByTestId('access-owner-only')).toBeTruthy();
    expect(document.querySelectorAll('input')).toHaveLength(0);
  });
});

describe('AccessSection: sign-ups', () => {
  it('saves the policy', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 200, body: baseAccess({ signups: 'open', storedSignups: 'open' }) } : base(c));
    render(<AccessSection />);
    const open = (await screen.findByTestId('access-signups-open')) as HTMLInputElement;
    expect((screen.getByTestId('access-signups-invite') as HTMLInputElement).checked).toBe(true);
    await userEvent.click(open);
    await waitFor(() => expect(writes()[0]).toEqual({ url: '/api/admin/access', method: 'PATCH', body: { signups: 'open' } }));
    expect(open.checked).toBe(true);
    expect(screen.getByLabelText('Anyone with the link can sign up')).toBeTruthy();
  });

  it('puts the choice back when saving fails', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 500, body: { error: 'boom', message: 'Nope.' } } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('access-signups-open'));
    expect((await screen.findByRole('alert')).textContent).toBe('Nope.');
    expect((screen.getByTestId('access-signups-invite') as HTMLInputElement).checked).toBe(true);
  });

  it('is disabled with a note while dev login forces sign-ups open', async () => {
    access = baseAccess({ signups: 'open', storedSignups: 'invite', signupsForcedOpen: true });
    render(<AccessSection />);
    const open = (await screen.findByTestId('access-signups-open')) as HTMLInputElement;
    expect(open.disabled).toBe(true);
    expect(open.matches(':disabled')).toBe(true);
    expect(screen.getByTestId('access-signups-forced').textContent).toMatch(/developer sign-in/);
  });
});

describe('AccessSection: invites and members', () => {
  it('lists only pending invites, with expiry', async () => {
    render(<AccessSection />);
    const rows = await screen.findAllByTestId('invite-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toMatch(/bo@example.com.*Expires in 3 days/);
    expect(rows[1].textContent).toMatch(/Anyone with the link.*Expires in 5 hours/);
  });

  it('creates an invite and shows its link once, with Copy', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const base = respond;
    respond = (c) => (c.method === 'POST' && c.url === '/api/admin/invites'
      ? { status: 201, body: { invite: invite({ id: 'new', email: 'di@example.com' }), url: 'https://notes.example.com/signin?invite=tok' } }
      : base(c));
    render(<AccessSection />);
    await userEvent.type(await screen.findByTestId('invite-email'), 'di@example.com');
    await userEvent.click(screen.getByTestId('invite-create'));
    const url = (await screen.findByTestId('invite-url')) as HTMLInputElement;
    expect(url.value).toBe('https://notes.example.com/signin?invite=tok');
    expect(url.readOnly).toBe(true);
    expect(writes()[0]).toEqual({ url: '/api/admin/invites', method: 'POST', body: { email: 'di@example.com' } });
    expect(screen.getAllByTestId('invite-row')).toHaveLength(3);
    await userEvent.click(screen.getByTestId('invite-url-copy'));
    expect(writeText).toHaveBeenCalledWith('https://notes.example.com/signin?invite=tok');
    expect(screen.getByTestId('invite-url-copy').textContent).toBe('Copied');
    await userEvent.click(screen.getByTestId('invite-created-done'));
    expect(screen.queryByTestId('invite-url')).toBeNull();
  });

  it('sends null for an invite anyone can use', async () => {
    const base = respond;
    respond = (c) => (c.method === 'POST' ? { status: 201, body: { invite: invite({ id: 'n2' }), url: 'https://x/signin?invite=t' } } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('invite-create'));
    await screen.findByTestId('invite-url');
    expect(writes()[0].body).toEqual({ email: null });
  });

  it('revokes a pending invite', async () => {
    const base = respond;
    respond = (c) => (c.method === 'DELETE' ? { status: 204 } : base(c));
    render(<AccessSection />);
    const rows = await screen.findAllByTestId('invite-row');
    await userEvent.click(within(rows[0]).getByTestId('invite-revoke'));
    await waitFor(() => expect(screen.getAllByTestId('invite-row')).toHaveLength(1));
    expect(writes()[0]).toEqual({ url: '/api/admin/invites/i1', method: 'DELETE', body: undefined });
  });

  it('lists members read-only, owner marked', async () => {
    render(<AccessSection />);
    const rows = await screen.findAllByTestId('member-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toMatch(/^AdaOwner/);
    expect(rows[1].textContent).toMatch(/^cy@example.com/);
    expect(within(rows[1]).queryByRole('button')).toBeNull();
  });
});

describe('AccessSection: Google sign-in', () => {
  it('saves a client and never renders the secret', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PUT'
      // Even if a server ever echoed it back, the page must not show it.
      ? { status: 200, body: { ...baseAccess({ google: { source: 'settings', clientId: 'cid.apps.googleusercontent.com', hasSecret: true, redirectUri: access.google.redirectUri } }), clientSecret: SECRET } }
      : base(c));
    render(<AccessSection />);
    expect((await screen.findByTestId('google-redirect')) as HTMLInputElement).toBeTruthy();
    expect((screen.getByTestId('google-redirect') as HTMLInputElement).value).toBe('https://notes.example.com/api/auth/google/callback');
    expect(screen.getByTestId('google-state').textContent).toBe('Google sign-in is off.');
    const secretInput = screen.getByTestId('google-client-secret') as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    await userEvent.type(screen.getByTestId('google-client-id'), 'cid.apps.googleusercontent.com');
    await userEvent.type(secretInput, SECRET);
    await userEvent.click(screen.getByTestId('google-save'));
    await screen.findByTestId('google-secret-saved');
    expect(writes()[0]).toEqual({ url: '/api/admin/google', method: 'PUT', body: { clientId: 'cid.apps.googleusercontent.com', clientSecret: SECRET } });
    expect((screen.getByTestId('google-client-secret') as HTMLInputElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(screen.getByTestId('google-state').textContent).toBe('Google sign-in is on.');
    expect(screen.getByTestId('google-remove')).toBeTruthy();
  });

  it('starts with an empty secret field when one is saved, and needs it again to change', async () => {
    access = baseAccess({ google: { source: 'settings', clientId: 'cid', hasSecret: true, redirectUri: 'https://x/cb' } });
    render(<AccessSection />);
    const secretInput = (await screen.findByTestId('google-client-secret')) as HTMLInputElement;
    expect(secretInput.value).toBe('');
    expect(screen.getByTestId('google-secret-saved').textContent).toBe('Saved');
    expect((screen.getByTestId('google-client-id') as HTMLInputElement).value).toBe('cid');
    await userEvent.click(screen.getByTestId('google-save'));
    expect(screen.getByRole('alert').textContent).toMatch(/Paste the client secret again/);
    expect(writes()).toHaveLength(0);
  });

  it('removes the client', async () => {
    access = baseAccess({ google: { source: 'settings', clientId: 'cid', hasSecret: true, redirectUri: 'https://x/cb' } });
    const base = respond;
    respond = (c) => (c.method === 'DELETE' ? { status: 200, body: baseAccess() } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('google-remove'));
    expect((await screen.findByRole('status')).textContent).toBe('Removed. Google sign-in is off.');
    expect(writes()[0]).toEqual({ url: '/api/admin/google', method: 'DELETE', body: undefined });
    expect(screen.queryByTestId('google-secret-saved')).toBeNull();
  });

  it('is read-only when the server environment sets it', async () => {
    access = baseAccess({ google: { source: 'env', clientId: 'env-cid', hasSecret: true, redirectUri: 'https://x/cb' } });
    render(<AccessSection />);
    const env = await screen.findByTestId('google-env');
    expect(env.textContent).toMatch(/Set in the server environment/);
    expect(env.textContent).toMatch(/env-cid/);
    expect(screen.queryByTestId('google-client-secret')).toBeNull();
    expect(screen.queryByTestId('google-save')).toBeNull();
    expect((screen.getByTestId('google-redirect') as HTMLInputElement).value).toBe('https://x/cb');
  });
});

describe('AccessSection: when to ask for sign-in', () => {
  const withSignIn = (over: Partial<AccessSettings['signIn']>) =>
    baseAccess({ signIn: { mode: 'always', stored: 'always', fromEnv: false, ownerHasPassword: true, ownerOtherWayIn: false, ...over } });
  const radio = (v: string) => screen.getByTestId(`sign-in-mode-${v}`) as HTMLInputElement;

  it('shows the three choices with the stored one picked', async () => {
    access = withSignIn({ mode: 'home', stored: 'home' });
    render(<AccessSection />);
    await screen.findByTestId('sign-in-mode');
    expect(radio('home').checked).toBe(true);
    expect(radio('always').checked).toBe(false);
    expect(screen.getByText('Only away from home')).toBeTruthy();
    expect(screen.getByText('Anyone who can open this address is signed in as you.')).toBeTruthy();
  });

  it('saves "home" straight away', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 200, body: withSignIn({ mode: 'home', stored: 'home' }) } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('sign-in-mode-home'));
    await waitFor(() => expect(writes()[0]).toEqual({ url: '/api/admin/access', method: 'PATCH', body: { signInMode: 'home' } }));
    expect((await screen.findByTestId('sign-in-mode-message')).textContent).toMatch(/home network sign you in automatically/);
    expect(radio('home').checked).toBe(true);
  });

  it('asks for a deliberate confirm before "never", and can be cancelled', async () => {
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 200, body: withSignIn({ mode: 'never', stored: 'never' }) } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('sign-in-mode-never'));
    const warning = screen.getByTestId('sign-in-mode-never-warning');
    expect(warning.textContent).toMatch(/Anyone who can open this address will be you/);
    expect(writes()).toHaveLength(0);
    await userEvent.click(screen.getByTestId('sign-in-mode-never-cancel'));
    expect(screen.queryByTestId('sign-in-mode-never-warning')).toBeNull();
    expect(radio('always').checked).toBe(true);
    expect(writes()).toHaveLength(0);

    await userEvent.click(screen.getByTestId('sign-in-mode-never'));
    await userEvent.click(screen.getByTestId('sign-in-mode-never-confirm'));
    await waitFor(() => expect(writes()[0]).toEqual({ url: '/api/admin/access', method: 'PATCH', body: { signInMode: 'never', confirmNever: true } }));
    await waitFor(() => expect(screen.queryByTestId('sign-in-mode-never-warning')).toBeNull());
    expect(radio('never').checked).toBe(true);
  });

  it('shows the server’s refusal and puts the choice back', async () => {
    access = withSignIn({ mode: 'never', stored: 'never', ownerHasPassword: false, ownerOtherWayIn: true });
    const base = respond;
    respond = (c) => (c.method === 'PATCH' ? { status: 409, body: { error: 'would_lock_out', message: 'Set a password first.' } } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('sign-in-mode-always'));
    expect((await screen.findByRole('alert')).textContent).toBe('Set a password first.');
    expect(radio('never').checked).toBe(true);
  });

  it('turns "Always" off while the owner has no password and no other way in', async () => {
    access = withSignIn({ mode: 'home', stored: 'home', ownerHasPassword: false });
    render(<AccessSection />);
    await screen.findByTestId('sign-in-mode');
    expect(radio('always').disabled).toBe(true);
    expect(radio('never').disabled).toBe(false);
    expect(screen.getByTestId('sign-in-mode-needs-password').textContent).toMatch(/would lock you out/);
  });

  it('is read-only when SIGN_IN_MODE is set on the server', async () => {
    access = withSignIn({ mode: 'never', stored: 'always', fromEnv: true });
    render(<AccessSection />);
    await screen.findByTestId('sign-in-mode');
    expect(radio('never').checked).toBe(true);
    for (const v of ['always', 'home', 'never']) expect(radio(v).matches(':disabled')).toBe(true);
    expect(screen.getByTestId('sign-in-mode-env').textContent).toMatch(/SIGN_IN_MODE/);
  });
});

describe('AccessSection: the owner’s password', () => {
  it('removes it with the current password', async () => {
    const base = respond;
    respond = (c) => {
      if (c.method !== 'DELETE' || c.url !== '/api/account/password') return base(c);
      access = baseAccess({ signIn: { ...access.signIn, ownerHasPassword: false } });
      return { status: 200, body: { ok: true } };
    };
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('owner-password-remove-open'));
    await userEvent.click(screen.getByTestId('owner-password-remove'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/current password/);
    expect(writes()).toHaveLength(0);
    await userEvent.type(screen.getByTestId('owner-password-current'), 'correct horse battery');
    await userEvent.click(screen.getByTestId('owner-password-remove'));
    await waitFor(() => expect(writes()[0]).toEqual({ url: '/api/account/password', method: 'DELETE', body: { currentPassword: 'correct horse battery' } }));
    expect((await screen.findByTestId('owner-password-message')).textContent).toBe('Password removed.');
    expect(await screen.findByTestId('owner-password-set')).toBeTruthy();
    expect(sessionStore.get().auth?.hasPassword).toBe(false);
  });

  it('explains a refusal and clears the typed password', async () => {
    const base = respond;
    respond = (c) => (c.method === 'DELETE' ? { status: 409, body: { error: 'would_lock_out', message: 'You’d be locked out.' } } : base(c));
    render(<AccessSection />);
    await userEvent.click(await screen.findByTestId('owner-password-remove-open'));
    await userEvent.type(screen.getByTestId('owner-password-current'), 'correct horse battery');
    await userEvent.click(screen.getByTestId('owner-password-remove'));
    expect((await screen.findByRole('alert')).textContent).toBe('You’d be locked out.');
    expect((screen.getByTestId('owner-password-current') as HTMLInputElement).value).toBe('');
  });
});
