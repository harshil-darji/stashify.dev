// OWNER: S02 auth. Sign-in page and the magic-link flow against the real production-mode server
// (global setup: ENABLE_DEV_LOGIN=1 + MAGIC_LINK_ENABLED=1, no Google env), which returns the
// link as `devLink` because dev-login is on.
import { test, expect } from './fixtures/test';
import { APP_NAME, APP_TAGLINE } from '../shared/brand';

const t = {
  email: '[data-testid="magic-email"]',
  submit: '[data-testid="magic-submit"]',
  sent: '[data-testid="magic-sent"]',
  devLink: '[data-testid="magic-dev-link"]',
  error: '[data-testid="signin-error"]',
  google: '[data-testid="google-signin"]',
};

async function signedInEmail(page: import('@playwright/test').Page): Promise<string | null> {
  const r = await page.request.get('/api/auth/me');
  const body = (await r.json()) as { user: { email: string } | null };
  return body.user?.email ?? null;
}

test.describe('sign-in page', () => {
  test('is calm: wordmark, tagline, email field, and no Google button when unset', async ({ page }) => {
    await page.goto('/signin');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(APP_NAME);
    await expect(page.getByText(APP_TAGLINE)).toBeVisible();
    await expect(page.locator(t.email)).toBeVisible();
    await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
    await expect(page.locator(t.google)).toHaveCount(0);
    await expect(page.getByText('Continue with Google')).toHaveCount(0);
    const me = await (await page.request.get('/api/auth/me')).json();
    expect(me.providers.google).toBe(false);
  });

  test('a signed-out visit to any page shows sign-in', async ({ page }) => {
    await page.goto('/library');
    await expect(page.locator(t.email)).toBeVisible();
  });
});

test.describe('magic link', () => {
  test('signs in through devLink', async ({ page, email }) => {
    await page.goto('/signin');
    await page.locator(t.email).fill(email);
    await page.locator(t.submit).click();
    await expect(page.locator(t.sent)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.locator(t.sent)).toContainText(email);
    await page.locator(t.devLink).click();
    await expect(page).not.toHaveURL(/\/signin/);
    await expect(page.locator(t.email)).toHaveCount(0);
    expect(await signedInEmail(page)).toBe(email);
  });

  test('returns to the page the person started on', async ({ page, email }) => {
    await page.goto('/library');
    await page.locator(t.email).fill(email);
    await page.locator(t.submit).click();
    await page.locator(t.devLink).click();
    await expect(page).toHaveURL(/\/library$/);
    expect(await signedInEmail(page)).toBe(email);
  });

  test('a used link lands on a calm error and does not sign in', async ({ page, browser, email }) => {
    const r = await page.request.post('/api/auth/magic/request', { data: { email } });
    const { devLink } = (await r.json()) as { devLink: string };
    await page.goto(devLink);
    expect(await signedInEmail(page)).toBe(email);

    const other = await browser.newContext();
    const p2 = await other.newPage();
    await p2.goto(devLink);
    await expect(p2).toHaveURL(/\/signin\?error=link/);
    await expect(p2.locator(t.error)).toContainText('expired or was already used');
    expect(await signedInEmail(p2)).toBeNull();
    await other.close();
  });

  test('an outside redirectTo falls back to this site', async ({ page, email, baseURL }) => {
    const r = await page.request.post('/api/auth/magic/request', { data: { email, redirectTo: 'https://evil.com/phish' } });
    const { devLink } = (await r.json()) as { devLink: string };
    await page.goto(devLink);
    expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
    expect(await signedInEmail(page)).toBe(email);
  });

  test('sign-out ends the session', async ({ page, email }) => {
    const r = await page.request.post('/api/auth/magic/request', { data: { email } });
    await page.goto(((await r.json()) as { devLink: string }).devLink);
    expect(await signedInEmail(page)).toBe(email);
    const out = await page.request.post('/api/auth/signout', { data: {} });
    expect(out.ok()).toBeTruthy();
    expect(await signedInEmail(page)).toBeNull();
    await page.goto('/');
    await expect(page.locator(t.email)).toBeVisible();
  });
});

test.describe('Google', () => {
  test('start is 404 when not configured', async ({ page }) => {
    const r = await page.request.get('/api/auth/google/start', { maxRedirects: 0 });
    expect(r.status()).toBe(404);
  });
});
