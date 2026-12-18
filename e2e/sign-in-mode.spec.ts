// Slice F. Optional password and "When to ask for sign-in": the owner sets up without a password
// and the notebook opens; this computer then signs in automatically; Settings > People & access
// shows the three choices and switching works ("Never" needs a confirm, "Always" needs a
// password); the password can be removed again.
// Runs against its own server (fresh database, ENABLE_DEV_LOGIN and MAGIC_LINK_ENABLED off), on
// 127.0.0.1, so every browser here counts as "this computer".
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { startAppServer, type AppServer } from './fixtures/server';
import { ROUTES } from '../shared/api';

const OWNER = { name: 'Juno Park', email: 'juno.park@example.com', password: 'lanterns over the harbour' };

let srv: AppServer;
const contexts: BrowserContext[] = [];

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: srv.baseURL, reducedMotion: 'reduce' });
  contexts.push(ctx);
  return ctx.newPage();
}

async function me(page: Page): Promise<{ user: { email: string } | null; auth: { role: string | null; autoSignIn?: boolean; signInMode?: string } }> {
  return (await page.request.get(ROUTES.auth.me)).json();
}

const radio = (page: Page, v: string) => page.locator(`[data-testid="sign-in-mode-${v}"]`);

test.describe.configure({ mode: 'serial' });

test.describe('optional password and when to ask for sign-in', () => {
  let owner: Page;

  test.beforeAll(async () => {
    srv = await startAppServer({ ENABLE_DEV_LOGIN: '0', MAGIC_LINK_ENABLED: '0' });
  });

  test.afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
    await srv?.stop();
  });

  test('the owner sets up without a password and the notebook opens', async ({ browser }) => {
    owner = await newPage(browser);
    await owner.goto('/');
    const setup = owner.locator('[data-testid="owner-setup"]');
    await expect(setup).toBeVisible();
    await expect(owner.locator('[data-testid="setup-password-hint"]')).toHaveText('Optional. Without one, this computer and your home network sign you in automatically.');
    await owner.locator('[data-testid="setup-name"]').fill(OWNER.name);
    await owner.locator('[data-testid="setup-email"]').fill(OWNER.email);
    await owner.locator('[data-testid="setup-submit"]').click();
    await expect(owner.locator('main.signin')).toHaveCount(0, { timeout: 15_000 });
    await expect(owner.locator('.app-shell')).toBeVisible();
    const m = await me(owner);
    expect(m.user?.email).toBe(OWNER.email);
    expect(m.auth).toMatchObject({ role: 'owner', signInMode: 'home', autoSignIn: false });
  });

  test('another browser on this computer is signed in automatically, with no Sign out', async ({ browser }) => {
    const page = await newPage(browser);
    await page.goto('/library');
    await expect(page.locator('.app-shell')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('main.signin')).toHaveCount(0);
    expect(await me(page)).toMatchObject({ user: { email: OWNER.email }, auth: { role: 'owner', autoSignIn: true } });
    // Nothing was stored for it: no session cookie.
    expect((await page.context().cookies()).filter((c) => c.httpOnly)).toHaveLength(0);
    await page.goto('/settings/profile');
    await expect(page.locator('[data-testid="set-auto-signin"]')).toBeVisible();
    await expect(page.locator('[data-testid="set-signout"]')).toHaveCount(0);
  });

  test('People & access shows the three choices, and switching works', async ({ browser }) => {
    await owner.goto('/settings/access');
    await expect(owner.locator('[data-testid="sign-in-mode"]')).toBeVisible();
    for (const v of ['always', 'home', 'never']) await expect(radio(owner, v)).toBeVisible();
    await expect(radio(owner, 'home')).toBeChecked();
    // No password and no other way in: "Always" would lock the owner out.
    await expect(radio(owner, 'always')).toBeDisabled();
    await expect(owner.locator('[data-testid="sign-in-mode-needs-password"]')).toBeVisible();

    // "Never" asks first; Cancel leaves "home" in place.
    await radio(owner, 'never').check();
    const warning = owner.locator('[data-testid="sign-in-mode-never-warning"]');
    await expect(warning).toBeVisible();
    await owner.locator('[data-testid="sign-in-mode-never-cancel"]').click();
    await expect(warning).toHaveCount(0);
    await expect(radio(owner, 'home')).toBeChecked();
    expect((await me(owner)).auth.signInMode).toBe('home');

    await radio(owner, 'never').check();
    await owner.locator('[data-testid="sign-in-mode-never-confirm"]').click();
    await expect(owner.locator('[data-testid="sign-in-mode-message"]')).toContainText('Anyone who can open this address');
    await expect(radio(owner, 'never')).toBeChecked();
    expect((await me(owner)).auth.signInMode).toBe('never');

    await radio(owner, 'home').check();
    await expect(owner.locator('[data-testid="sign-in-mode-message"]')).toContainText('home network');
    expect((await me(owner)).auth.signInMode).toBe('home');

    // With a password, "Always" can be chosen, and a new browser has to sign in.
    await owner.goto('/settings/devices');
    await owner.locator('[data-testid="password-set-open"]').click();
    await owner.locator('[data-testid="password-set-new"]').fill(OWNER.password);
    await owner.locator('[data-testid="password-set-submit"]').click();
    await expect(owner.locator('[data-testid="password-set-message"]')).toContainText('Password saved');

    await owner.goto('/settings/access');
    await expect(radio(owner, 'always')).toBeEnabled();
    await radio(owner, 'always').check();
    await expect(owner.locator('[data-testid="sign-in-mode-message"]')).toContainText('Everyone signs in');
    await expect(radio(owner, 'always')).toBeChecked();

    const stranger = await newPage(browser);
    await stranger.goto('/library');
    await expect(stranger.locator('[data-testid="password-submit"]')).toBeVisible({ timeout: 15_000 });
    await expect(stranger.locator('.app-shell')).toHaveCount(0);
    expect((await me(stranger)).user).toBeNull();
  });

  test('the password can be removed again, but not while it would lock the owner out', async () => {
    await owner.goto('/settings/access');
    const open = owner.locator('[data-testid="owner-password-remove-open"]');
    await open.click();
    await owner.locator('[data-testid="owner-password-current"]').fill(OWNER.password);
    await owner.locator('[data-testid="owner-password-remove"]').click();
    await expect(owner.locator('[data-testid="owner-password-message"]')).toContainText('locked out');

    await radio(owner, 'home').check();
    await expect(radio(owner, 'home')).toBeChecked();
    await owner.locator('[data-testid="owner-password-current"]').fill(OWNER.password);
    await owner.locator('[data-testid="owner-password-remove"]').click();
    await expect(owner.locator('[data-testid="owner-password-message"]')).toHaveText('Password removed.');
    await expect(owner.locator('[data-testid="owner-password-set"]')).toBeVisible();
    await expect(radio(owner, 'always')).toBeDisabled();
  });
});
