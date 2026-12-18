// Slice F. Sign-in without dev login or email links: the first visitor sets up the owner with a
// password, then password sign-in, pairing a second browser with a code, the devices list and
// signing a device out, and an invite link under the invite-only default.
// Runs against its own server (fresh database, ENABLE_DEV_LOGIN and MAGIC_LINK_ENABLED off).
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { startAppServer, type AppServer } from './fixtures/server';
import { ROUTES } from '../shared/api';

const OWNER = { name: 'Rowan Field', email: 'rowan.field@example.com', password: 'a quiet morning by the lake' };
const INVITED = { name: 'Ines Moreau', email: 'ines.moreau@example.com', password: 'paper boats on a pond' };

let srv: AppServer;
const contexts: BrowserContext[] = [];

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: srv.baseURL, reducedMotion: 'reduce' });
  contexts.push(ctx);
  return ctx.newPage();
}

/** Signed in: the sign-in screen is gone, the app shell is up and the server knows the session. */
async function expectSignedIn(page: Page): Promise<void> {
  await expect(page.locator('main.signin')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.app-shell')).toBeVisible();
  expect((await (await page.request.get(ROUTES.auth.me)).json()).user).not.toBeNull();
}

async function role(page: Page): Promise<string | null> {
  const r = await page.request.get(ROUTES.auth.me);
  return ((await r.json()) as { auth?: { role: string | null } }).auth?.role ?? null;
}

test.describe.configure({ mode: 'serial' });

test.describe('accounts on a fresh instance', () => {
  let owner: Page;

  test.beforeAll(async () => {
    srv = await startAppServer({ ENABLE_DEV_LOGIN: '0', MAGIC_LINK_ENABLED: '0' });
  });

  test.afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
    await srv?.stop();
  });

  test('the first visitor sets up the owner with a password', async ({ browser }) => {
    owner = await newPage(browser);
    // A signed-out visit to any page shows sign-in in place.
    await owner.goto('/library');
    const setup = owner.locator('[data-testid="owner-setup"]');
    await expect(setup).toBeVisible();
    // No other way in yet: no password sign-in, no pairing, no sign-up toggle.
    await expect(owner.locator('[data-testid="password-submit"]')).toHaveCount(0);
    await expect(owner.locator('[data-testid="pair-link"]')).toHaveCount(0);

    await owner.locator('[data-testid="setup-name"]').fill(OWNER.name);
    await owner.locator('[data-testid="setup-email"]').fill(OWNER.email);
    await owner.locator('[data-testid="setup-password"]').fill('too short');
    await owner.locator('[data-testid="setup-submit"]').click();
    await expect(setup.getByRole('alert')).toBeVisible();

    await owner.locator('[data-testid="setup-password"]').fill(OWNER.password);
    await owner.locator('[data-testid="setup-submit"]').click();
    await expectSignedIn(owner);
    expect(await role(owner)).toBe('owner');
  });

  test('a second visitor sees sign-in, not setup, and can’t create an account', async ({ browser }) => {
    const page = await newPage(browser);
    await page.goto('/signin');
    await expect(page.locator('[data-testid="password-submit"]')).toBeVisible();
    await expect(page.locator('[data-testid="owner-setup"]')).toHaveCount(0);
    // Invite-only is the default when dev login is off.
    await expect(page.locator('[data-testid="signup-toggle"]')).toHaveCount(0);
    const r = await page.request.post('/api/auth/password/signup', { data: { email: 'stray@example.com', password: 'a long enough password' } });
    expect(r.status()).toBe(403);
  });

  test('sign out, then sign back in with the password', async () => {
    await owner.goto('/settings/profile');
    await owner.locator('[data-testid="set-signout"]').click();
    await expect(owner).toHaveURL(/\/signin/);

    await owner.locator('[data-testid="magic-email"]').fill(OWNER.email);
    await owner.locator('[data-testid="password-input"]').fill('not the password at all');
    await owner.locator('[data-testid="password-submit"]').click();
    await expect(owner.getByRole('alert').first()).toBeVisible();
    await expect(owner).toHaveURL(/\/signin/);

    await owner.locator('[data-testid="password-input"]').fill(OWNER.password);
    await owner.locator('[data-testid="password-submit"]').click();
    await expectSignedIn(owner);
    expect(await role(owner)).toBe('owner');
  });

  test('a code pairs a second browser, and signing it out ends its session', async ({ browser }) => {
    await owner.goto('/settings/devices');
    await owner.locator('[data-testid="pair-create"]').click();
    const display = owner.locator('[data-testid="pair-code-display"]');
    await expect(display).toBeVisible();
    const code = (await display.innerText()).replace(/\D+/g, '');
    expect(code).toMatch(/^\d{8}$/);

    const second = await newPage(browser);
    await second.goto('/signin');
    await second.locator('[data-testid="pair-link"]').click();
    await expect(second.locator('[data-testid="pair-form"]')).toBeVisible();
    await second.locator('[data-testid="pair-code"]').fill(code);
    await second.locator('[data-testid="pair-submit"]').click();
    await expectSignedIn(second);
    expect(await role(second)).toBe('owner');

    // The code works once.
    const again = await second.request.post('/api/auth/pair/redeem', { data: { code } });
    expect(again.status()).toBeGreaterThanOrEqual(400);

    await owner.reload();
    const rows = owner.locator('[data-testid="device-row"]');
    await expect(rows).toHaveCount(2);
    await expect(owner.locator('[data-testid="device-row"][data-current="true"]')).toHaveCount(1);
    const other = owner.locator('[data-testid="device-row"]:not([data-current="true"])');
    await other.locator('[data-testid="device-revoke"]').click();
    await expect(rows).toHaveCount(1);
    await expect(owner.getByRole('status').filter({ hasText: /^Signed out/ })).toBeVisible();

    // The second browser's next request is refused, and it lands on sign-in.
    expect((await second.request.get(ROUTES.notes)).status()).toBe(401);
    await second.reload();
    await expect(second.locator('[data-testid="password-submit"]')).toBeVisible();
    await expect(second.locator('.app-shell')).toHaveCount(0);
  });

  test('an invite link creates one account with a password', async ({ browser }) => {
    await owner.goto('/settings/access');
    await expect(owner.locator('[data-testid="invites-empty"]')).toBeVisible();
    await owner.locator('[data-testid="invite-create"]').click();
    const url = await owner.locator('[data-testid="invite-url"]').inputValue();
    expect(url).toContain('/signin?invite=');
    await expect(owner.locator('[data-testid="invite-row"]')).toHaveCount(1);

    const guest = await newPage(browser);
    await guest.goto(url);
    await expect(guest.locator('[data-testid="invite-valid"]')).toBeVisible();
    await guest.locator('[data-testid="signup-name"]').fill(INVITED.name);
    await guest.locator('[data-testid="magic-email"]').fill(INVITED.email);
    await guest.locator('[data-testid="password-input"]').fill(INVITED.password);
    await guest.locator('[data-testid="signup-submit"]').click();
    await expectSignedIn(guest);
    expect(await role(guest)).toBe('member');

    // Used once: the same link no longer works.
    const late = await newPage(browser);
    await late.goto(url);
    await expect(late.locator('[data-testid="invite-invalid"]')).toBeVisible();
    await expect(late.locator('[data-testid="signup-toggle"]')).toHaveCount(0);

    // The owner sees the new member, and the invite is no longer waiting.
    await owner.reload();
    await expect(owner.locator('[data-testid="member-row"]').filter({ hasText: INVITED.email })).toBeVisible();
    await expect(owner.locator('[data-testid="invites-empty"]')).toBeVisible();
  });
});
