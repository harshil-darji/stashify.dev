// Slice F. Connect apps end to end: a fake MCP app (its own OAuth server with dynamic client
// registration) connected through the real sign-in popup, then the side chat calling its tools.
// Reads run on their own; a write pauses on an approval card until the writer decides.
import type { Page } from '@playwright/test';
import { test, expect, FAKE_APP_ID, FAKE_APP_NAME } from './fixtures/fakeApp';
import { sel } from './fixtures/test';

const tile = (page: Page) => page.locator(`[data-testid="app-tile"][data-connector="${FAKE_APP_ID}"]`);
const aiMessages = (page: Page) => page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`);

/** Settings › Connect apps → Sign in on the fake app → the popup signs in and reports back. */
async function connectFakeApp(page: Page): Promise<void> {
  await page.goto('/settings/apps');
  await expect(tile(page)).toBeVisible();
  await expect(tile(page)).toHaveAttribute('data-status', 'none');
  const [popup] = await Promise.all([
    page.context().waitForEvent('page'),
    tile(page).locator('[data-testid="app-signin"]').click(),
  ]);
  // The fake approves at once and sends the popup back to our callback, which lands on
  // /settings/apps?connected=fake-notes; that page tells the main tab and closes itself.
  await popup.waitForEvent('close', { timeout: 15_000 }).catch(async () => {
    await expect(popup).toHaveURL(/\/settings\/apps/);
    await popup.close();
  });
  await expect(tile(page)).toHaveAttribute('data-status', 'connected', { timeout: 10_000 });
  await expect(tile(page).locator('[data-testid="app-status"]')).toHaveText(/^Connected/);
}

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

const callsTo = (calls: { tool: string }[], tool: string) => calls.filter((c) => c.tool === tool).length;

test.describe('connect apps', () => {
  test('sign in through the popup, set access, then disconnect', async ({ page, signIn, fakeApp }) => {
    await signIn();
    const registrations = fakeApp.fake.registrations;
    await connectFakeApp(page);
    expect(fakeApp.fake.registrations).toBe(registrations + 1); // dynamic client registration

    // The connection panel lists the three tools; only the read one is offered at first.
    const t = tile(page);
    await expect(t.locator('[data-testid="app-access-read"]')).toBeChecked();
    await t.locator('.apps-tools-wrap summary').click();
    await expect(t.locator('[data-testid="app-tool"]')).toHaveCount(3);
    await expect(t.locator('[data-testid="app-tool"][data-tool="search_notes"]')).not.toHaveClass(/is-off/);
    await expect(t.locator('[data-testid="app-tool"][data-tool="create_page"]')).toHaveClass(/is-off/);

    await t.locator('[data-testid="app-access-write"]').check();
    await expect(t.locator('[data-testid="app-tool"][data-tool="create_page"]')).not.toHaveClass(/is-off/);
    await expect(t.locator('[data-testid="app-tool"][data-tool="create_page"] [data-testid="app-tool-asks"]')).toBeVisible();
    // Saved on the server.
    await page.reload();
    await expect(tile(page).locator('[data-testid="app-access-write"]')).toBeChecked();

    await tile(page).locator('[data-testid="app-disconnect"]').click();
    await tile(page).locator('[data-testid="app-disconnect-confirm"]').click();
    await expect(tile(page)).toHaveAttribute('data-status', 'none');
    await expect(tile(page).locator('[data-testid="app-signin"]')).toHaveText('Sign in');
    await page.reload();
    await expect(tile(page).locator('[data-testid="app-signin"]')).toBeVisible();
  });

  test('the side chat reads on its own and asks before a write', async ({ page, signIn, createNote, openNote, fakeApp }) => {
    await signIn();
    await connectFakeApp(page);
    await tile(page).locator('[data-testid="app-access-write"]').check();
    await expect(tile(page).locator('[data-testid="app-access-write"]')).toBeChecked();

    const id = await createNote({ title: 'Tide tables', markdown: 'The spring tide comes twice a month.' });
    await openNote(id);
    const panel = await openChat(page);
    const calls = fakeApp.fake.calls;

    // A read tool runs without asking.
    const reads = callsTo(calls, 'search_notes');
    await send(page, 'call tool search_notes with {"query":"tides"}');
    const first = aiMessages(page).last();
    await expect(first).toContainText('Found: Field notes about tides', { timeout: 15_000 });
    await expect(first.locator('.chat-tool')).toContainText(`${FAKE_APP_NAME} · search_notes`);
    await expect(first.locator('[data-testid="approval-card"]')).toHaveCount(0);
    expect(callsTo(calls, 'search_notes')).toBe(reads + 1);

    // A write pauses on a card with the exact arguments, and nothing has run yet.
    const creates = callsTo(calls, 'create_page');
    await send(page, 'call tool create_page with {"title":"Draft"}');
    const card = panel.locator('[data-testid="approval-card"]').last();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveAttribute('data-status', 'pending');
    await expect(card).toContainText(FAKE_APP_NAME);
    await expect(card.locator('[data-testid="approval-args"]')).toContainText('"title": "Draft"');
    await expect(card.locator('[data-testid="approval-effect"]')).toHaveText('Makes changes');
    expect(callsTo(calls, 'create_page')).toBe(creates);

    // Allow once: it runs exactly once and the same answer carries on.
    await card.locator('[data-testid="approval-allow"]').click();
    const second = aiMessages(page).last();
    await expect(second).toContainText('Created page Draft', { timeout: 15_000 });
    await expect(card.locator('[data-testid="approval-status"]')).toHaveText('Allowed');
    expect(callsTo(calls, 'create_page')).toBe(creates + 1);

    // Don't allow: nothing runs and the answer says so.
    const deletes = callsTo(calls, 'delete_page');
    await send(page, 'call tool delete_page with {"id":"page-7"}');
    const denyCard = panel.locator('[data-testid="approval-card"]').last();
    await expect(denyCard).toHaveAttribute('data-status', 'pending', { timeout: 15_000 });
    await expect(denyCard.locator('[data-testid="approval-effect"]')).toHaveText('Deletes');
    await denyCard.locator('[data-testid="approval-deny"]').click();
    await expect(aiMessages(page).last()).toContainText('Okay, I left', { timeout: 15_000 });
    await expect(aiMessages(page).last()).toContainText('alone.');
    await expect(denyCard.locator('[data-testid="approval-status"]')).toHaveText('Not allowed');
    expect(callsTo(calls, 'delete_page')).toBe(deletes);

    // After a reload the decided cards stay decided and nothing runs again.
    await page.reload();
    const again = await openChat(page);
    await expect(again.locator('[data-testid="approval-card"]')).toHaveCount(2);
    await expect(again.locator('[data-testid="approval-allow"]')).toHaveCount(0);
    expect(callsTo(calls, 'create_page')).toBe(creates + 1);
  });
});
