// Clearing a noisy margin: Resolve all, Dismiss all and Clear and go quiet from the note header.
// Pinned threads stay. Runs against the real server with AI_PROVIDER=mock.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd, thoughtsOf } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

const [WALL, SEARCH, BOIL, , FOURTH] = MOCK_FACTS.map((f) => f.example);

async function noteWithThreeThreads(page: Page, fx: { signIn: () => Promise<unknown>; createNote: (o?: { title?: string }) => Promise<string>; openNote: (id: string) => Promise<void> }) {
  await fx.signIn();
  const id = await fx.createNote({ title: 'Noisy margin' });
  await fx.openNote(id);
  for (const fact of [WALL, SEARCH, BOIL]) {
    const before = await page.locator(sel.thread).count();
    await typeAtEnd(page, fact);
    await page.keyboard.press('Enter');
    await expect(page.locator(sel.thread)).toHaveCount(before + 1, { timeout: 15_000 });
  }
  return id;
}

const menu = (page: Page) => page.getByTestId('margin-menu');
const toast = (page: Page) => page.getByTestId('thread-toast');

test.describe('clearing the margin', () => {
  test('Resolve all keeps pinned notes, and Undo brings the rest back', async ({ page, signIn, createNote, openNote }) => {
    const id = await noteWithThreeThreads(page, { signIn, createNote, openNote });

    // Pin the first card: it must survive every bulk action.
    const first = page.locator(sel.thread).first();
    await first.hover();
    await first.locator(sel.threadPin).click();
    await expect(menu(page)).toContainText('2 open');

    await menu(page).click();
    await page.getByTestId('margin-resolve-all').click();
    await expect(page.locator(sel.thread)).toHaveCount(1);
    await expect(menu(page)).toHaveCount(0);
    await expect(toast(page)).toContainText('Settled 2 notes.');
    await expect.poll(async () => (await thoughtsOf(page, id)).map((t) => t.status).sort()).toEqual(['open', 'resolved', 'resolved']);

    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator(sel.thread)).toHaveCount(3);
    await expect(menu(page)).toContainText('2 open');
    await expect.poll(async () => (await thoughtsOf(page, id)).every((t) => t.status === 'open')).toBe(true);

    await menu(page).click();
    await page.getByTestId('margin-dismiss-all').click();
    await expect(page.locator(sel.thread)).toHaveCount(1);
    await expect(toast(page)).toContainText('Dismissed 2 notes.');
    await expect.poll(async () => (await thoughtsOf(page, id)).filter((t) => t.status === 'dismissed').length).toBe(2);
  });

  test('Clear and go quiet empties the margin and stops new notes until asked', async ({ page, signIn, createNote, openNote }) => {
    const id = await noteWithThreeThreads(page, { signIn, createNote, openNote });
    await expect(page.getByTestId('mode-picker')).toHaveAttribute('data-mode', 'auto');

    await menu(page).click();
    await page.getByTestId('margin-go-quiet').click();
    await expect(page.locator(sel.thread)).toHaveCount(0);
    await expect(toast(page)).toContainText('Dismissed 3 notes. Quiet until you ask.');
    await expect(page.getByTestId('mode-picker')).toHaveAttribute('data-mode', 'ask');

    // A new planted fact gets no margin note while the note is quiet.
    await typeAtEnd(page, FOURTH);
    await page.waitForTimeout(4_000);
    await expect(page.locator(sel.thread)).toHaveCount(0);
    expect((await thoughtsOf(page, id)).every((t) => t.status === 'dismissed')).toBe(true);

    // The choice is saved on the note.
    await page.reload();
    await page.locator(sel.editor).waitFor();
    await expect(page.getByTestId('mode-picker')).toHaveAttribute('data-mode', 'ask');
    await expect(menu(page)).toHaveCount(0);
  });
});
