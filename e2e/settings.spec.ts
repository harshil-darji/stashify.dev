// OWNER: S14 settings-memory. Settings dialog end to end.
import { test, expect } from './fixtures/test';
import { PAGES, ROUTES } from '../shared/api';

test.describe('settings', () => {
  test('dark theme applies immediately and survives a reload', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.settings('appearance'));
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await page.getByTestId('set-theme-dark').check({ force: true });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(async () => {
      const r = await page.request.get(ROUTES.settings);
      return ((await r.json()) as { prefs: { theme: string } }).prefs.theme;
    }).toBe('dark');
    await page.reload();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByTestId('set-theme-dark')).toBeChecked();
  });

  test('About you: add, edit and delete', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.settings('about-you'));
    await expect(page.getByTestId('memory-empty')).toBeVisible();

    await page.getByTestId('memory-input').fill('I teach 9th grade biology.');
    await page.getByTestId('memory-add').click();
    const item = page.getByTestId('memory-item');
    await expect(item).toHaveCount(1);
    await expect(item.getByTestId('memory-text')).toHaveText('I teach 9th grade biology.');

    await item.getByTestId('memory-edit').click();
    await page.getByTestId('memory-edit-input').fill('I teach 10th grade biology.');
    await page.getByTestId('memory-save').click();
    await expect(item.getByTestId('memory-text')).toHaveText('I teach 10th grade biology.');

    await page.reload();
    await expect(page.getByTestId('memory-text')).toHaveText('I teach 10th grade biology.');

    await page.getByTestId('memory-delete').click();
    await expect(page.getByTestId('memory-item')).toHaveCount(0);
    await expect(page.getByTestId('memory-undo')).toBeVisible();
    // The delete lands once the undo window passes.
    await expect.poll(async () => {
      const r = await page.request.get(ROUTES.memory);
      return ((await r.json()) as { items: unknown[] }).items.length;
    }, { timeout: 10_000 }).toBe(0);
  });

  test('search filters sections', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.settings());
    const search = page.getByTestId('settings-search');
    await expect(search).toBeFocused();
    await search.fill('theme');
    await expect(page.getByTestId('settings-section-appearance')).toBeVisible();
    await expect(page.getByTestId('settings-section-customize')).toHaveCount(0);
    await expect(page.getByTestId('settings-nav-help')).toHaveCount(0);
    await search.fill('no such setting here');
    await expect(page.getByTestId('settings-no-results')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(page.getByTestId('settings-section-customize')).toBeVisible();
  });

  test('usage shows used and limit', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.settings('usage'));
    await expect(page.getByTestId('usage-used')).toHaveText(/^\d+$/);
    const limit = page.getByTestId('usage-limit');
    if (await limit.count()) await expect(limit).toHaveText(/^\d+$/);
    else await expect(page.getByTestId('usage')).toContainText('no monthly limit');
  });

  test('own key is saved but never shown again', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.settings('profile'));
    await page.getByTestId('own-key-input').fill('sk-e2e-0123456789abcdefQRST');
    await page.getByTestId('own-key-save').click();
    await expect(page.getByTestId('own-key-state')).toContainText('…QRST');
    const body = await (await page.request.get(ROUTES.settings)).text();
    expect(body).not.toContain('0123456789abcdef');
    await page.reload();
    await expect(page.getByTestId('own-key-state')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('0123456789abcdef');
  });
});
