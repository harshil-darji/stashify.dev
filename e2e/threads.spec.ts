// OWNER: S09 threads-ui. Thread card journeys against the real app (mock AI provider).
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { ROUTES } from '../shared/api';

const FACT = MOCK_FACTS[0].example;

/** A note with one margin question on the planted fact; returns the card locator. */
async function noteWithThread(
  page: Page,
  fx: { signIn: () => Promise<unknown>; createNote: (o?: { title?: string }) => Promise<string>; openNote: (id: string) => Promise<void> },
) {
  await fx.signIn();
  const id = await fx.createNote({ title: 'Threads' });
  await fx.openNote(id);
  await typeAtEnd(page, FACT);
  const card = page.locator(sel.thread).first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.locator(sel.aiText).first()).not.toBeEmpty();
  return card;
}

test.describe('thread card', () => {
  test('reply streams an answer in the serif voice', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    const box = page.locator(sel.threadReply);
    await expect(box).toBeVisible();
    await box.fill('Is that really true?');
    await box.press('Enter');
    // The writer's reply shows in sans, then the AI answer arrives in a second AI block.
    await expect(card.locator('.thread-user-text')).toHaveText('Is that really true?');
    await expect(card.locator(sel.aiText)).toHaveCount(2, { timeout: 10_000 });
    await expect(card.locator(sel.aiText).nth(1)).toContainText('Good point');
    const fonts = await card.locator(sel.aiText).nth(1).evaluate((el) => getComputedStyle(el).fontFamily);
    const userFont = await card.locator('.thread-user-text').evaluate((el) => getComputedStyle(el).fontFamily);
    expect(fonts).not.toBe(userFont);
    await expect(box).toHaveValue('');
  });

  test('Shift+Enter adds a line; Escape collapses the card', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    const box = page.locator(sel.threadReply);
    await box.click();
    await page.keyboard.type('one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('two');
    await expect(box).toHaveValue('one\ntwo');
    await page.keyboard.press('Escape');
    await expect(card).not.toHaveClass(/is-active/);
  });

  test('"thanks, got it" resolves the thread, with undo', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    await page.locator(sel.threadReply).fill('thanks, got it');
    await page.locator(sel.threadReply).press('Enter');
    await expect(page.locator(sel.thread)).toHaveCount(0, { timeout: 10_000 });
    const undo = page.getByRole('button', { name: /undo/i });
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(page.locator(sel.thread)).toHaveCount(1);
  });

  test('Resolve hides the card; Pin keeps it visible after resolve', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    await card.locator(sel.threadPin).click();
    await expect(card.locator(sel.threadPin)).toHaveAttribute('aria-pressed', 'true');
    await card.locator(sel.threadResolve).click();
    await expect(page.locator(sel.thread)).toHaveCount(1);
    await expect(card).toHaveAttribute('data-status', 'resolved');
    // Unpin: a resolved, unpinned thread leaves the margin.
    await card.locator(sel.threadPin).click();
    await expect(page.locator(sel.thread)).toHaveCount(0);
    // Survives reload.
    await page.reload();
    await page.locator(sel.editor).waitFor();
    await expect(page.locator(sel.thread)).toHaveCount(0);
  });

  test('Dismiss hides the card and Undo brings it back', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.hover();
    await card.locator(sel.threadDismiss).click();
    await expect(page.locator(sel.thread)).toHaveCount(0);
    const toast = page.getByTestId('thread-toast');
    await expect(toast).toContainText(/dismissed/i);
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator(sel.thread)).toHaveCount(1);
  });

  test('Read aloud uses speech synthesis when the server has no TTS', async ({ page, signIn, createNote, openNote }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __spoken: string[] };
      w.__spoken = [];
      const synth = {
        speaking: false,
        pending: false,
        paused: false,
        speak(u: SpeechSynthesisUtterance) {
          w.__spoken.push(u.text);
          setTimeout(() => u.onend?.(new Event('end') as SpeechSynthesisEvent), 10);
        },
        cancel() {},
        pause() {},
        resume() {},
        getVoices: () => [],
        addEventListener() {},
        removeEventListener() {},
      };
      Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    });
    await page.route(`**${ROUTES.speak}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { available: false, voices: [] } })
        : route.fulfill({ status: 503, json: { error: 'unavailable', message: 'no tts' } }),
    );
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    await card.getByTestId('thread-more').click();
    await page.getByTestId('thread-speak').click();
    await expect
      .poll(async () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.join(' ')))
      .toContain(MOCK_FACTS[0].question.slice(0, 20));
  });

  test('full screen opens and Escape returns to the margin', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    await card.locator(sel.aiText).first().click();
    await card.getByTestId('thread-more').click();
    await page.getByTestId('thread-expand').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(FACT);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card).toHaveClass(/is-active/);
  });

  test('Turn into a note opens a new note', async ({ page, signIn, createNote, openNote }) => {
    const card = await noteWithThread(page, { signIn, createNote, openNote });
    const before = page.url();
    await card.locator(sel.aiText).first().click();
    await card.getByTestId('thread-more').click();
    await page.getByTestId('thread-to-note').click();
    await expect.poll(() => page.url()).not.toBe(before);
    await page.locator(sel.editor).waitFor();
  });
});
