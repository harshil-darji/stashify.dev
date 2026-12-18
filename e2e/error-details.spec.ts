// The real error behind "The model had trouble answering": a Details link next to the friendly
// line opens a small popover with the engine, status, message and a fix. The mock AI is made to
// fail with its test-only "[[mock-fail:<kind>]]" phrase (server/ai/provider/mock.ts).
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import type { Page } from '@playwright/test';

async function openChat(page: Page) {
  const panel = page.locator(sel.chatPanel);
  if (!(await panel.isVisible().catch(() => false))) await page.locator(sel.chatButton).click();
  await expect(panel).toBeVisible();
  return panel;
}

test.describe('error details', () => {
  test('a failed chat answer shows the friendly line and a Details popover', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Tides', markdown: 'Tides follow the Moon, mostly.' });
    await openNote(id);
    const panel = await openChat(page);

    const input = page.locator(sel.chatInput);
    await input.fill('Why do tides happen? [[mock-fail:429]]');
    await input.press('Enter');

    const notice = panel.locator('[data-testid="chat-notice"]');
    await expect(notice).toContainText('The model had trouble answering. Try again in a moment.');
    const link = notice.getByTestId('chat-error-details-link');
    await expect(link).toHaveAttribute('aria-expanded', 'false');
    await link.click();

    const pop = page.getByTestId('chat-error-details');
    await expect(pop).toBeVisible();
    await expect(pop.locator('.errd-title')).toHaveText('Rate limited');
    await expect(pop.getByTestId('chat-error-details-engine')).toHaveText('Mock AI');
    await expect(pop.getByTestId('chat-error-details-status')).toHaveText('429');
    await expect(pop.getByTestId('chat-error-details-message')).toContainText('rate limiting requests');
    await expect(pop.getByTestId('chat-error-details-hint')).toContainText('Wait a minute');
    // Not the owner of this site: no server paths or stack.
    await expect(pop.getByTestId('chat-error-details-debug')).toHaveCount(0);

    // The popover sits just above the friendly line (without covering it), inside the window.
    const nb = (await page.getByTestId('chat-notice').boundingBox())!;
    const pb = (await pop.boundingBox())!;
    expect(pb.y + pb.height).toBeLessThanOrEqual(nb.y + 1);
    expect(nb.y - (pb.y + pb.height)).toBeLessThan(20);
    expect(pb.x).toBeGreaterThanOrEqual(0);
    expect(pb.x + pb.width).toBeLessThanOrEqual(page.viewportSize()!.width);

    // Escape closes it and returns focus to the link.
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    await expect(link).toBeFocused();
    // The chat panel stays open.
    await expect(panel).toBeVisible();

    // Keyboard: Enter on the link opens it again; a click outside closes it.
    await page.keyboard.press('Enter');
    await expect(pop).toBeVisible();
    await page.locator(sel.editor).click();
    await expect(pop).toHaveCount(0);
  });

  test('a failed margin read shows the notice with its details', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Read along' });
    await openNote(id);
    await typeAtEnd(page, 'The tide turns twice a day here. [[mock-fail:401]]');

    const notice = page.getByTestId('ai-notice');
    await expect(notice).toContainText('Margin notes hit a problem with the model', { timeout: 10_000 });
    await notice.getByTestId('ai-notice-details-link').click();
    const pop = page.getByTestId('ai-notice-details');
    await expect(pop).toBeVisible();
    await expect(pop.getByTestId('ai-notice-details-status')).toHaveText('401');
    await expect(pop.getByTestId('ai-notice-details-message')).toContainText('rejected the API key');
    await expect(pop.getByTestId('ai-notice-details-hint')).toContainText('Check the API key');
  });
});
