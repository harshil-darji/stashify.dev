// Co-writer mode: a per-note switch that lets the AI draft and rewrite. Off by default.
// Runs against the real server with AI_PROVIDER=mock.
import { test, expect, sel } from './fixtures/test';
import type { Page } from '@playwright/test';

const NOTE = 'My blog post is about learning to bake sourdough at home. The first loaf was flat.';
const ASK = 'Write my blog intro for me.';

async function openChat(page: Page) {
  const panel = page.locator(sel.chatPanel);
  if (!(await panel.isVisible().catch(() => false))) await page.locator(sel.chatButton).click();
  await expect(panel).toBeVisible();
  return panel;
}

async function send(page: Page, text: string) {
  const input = page.locator(sel.chatInput);
  await input.fill(text);
  await input.press('Enter');
}

const aiMessages = (page: Page) => page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`);

test.describe('co-writer mode', () => {
  test('a write request is refused by default and answered once Co-writer is on', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Sourdough blog', markdown: NOTE });
    await openNote(id);

    const toggle = page.locator('[data-testid="cowriter-toggle"]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-testid="cowriter-chip"]')).toHaveCount(0);

    await openChat(page);
    await send(page, ASK);
    await expect(aiMessages(page).last()).toContainText(/won't write it/i, { timeout: 15_000 });

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid="cowriter-chip"]')).toBeVisible();

    await send(page, ASK);
    await expect(aiMessages(page)).toHaveCount(2, { timeout: 15_000 });
    const draft = aiMessages(page).last();
    await expect(draft).toContainText("Here's a draft you can paste in:", { timeout: 15_000 });
    await expect(draft).toContainText('sourdough');

    // The switch is saved on the note.
    await page.reload();
    await page.locator(sel.editor).waitFor();
    await expect(page.locator('[data-testid="cowriter-toggle"]')).toHaveAttribute('aria-pressed', 'true');

    // Turn off from the chip and the default comes back.
    await page.locator('[data-testid="cowriter-chip"]').getByRole('button', { name: /turn off/i }).click();
    await expect(page.locator('[data-testid="cowriter-toggle"]')).toHaveAttribute('aria-pressed', 'false');
    await openChat(page);
    await send(page, ASK);
    await expect(aiMessages(page)).toHaveCount(3, { timeout: 15_000 });
    await expect(aiMessages(page).last()).toContainText(/won't write it/i, { timeout: 15_000 });
  });
});
