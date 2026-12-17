// OWNER: S19 app-shell. First run: name prompt, welcome note with its anchored, answered
// thread and diagram; and writing that keeps working (and saving) while the AI is off.
import { test, expect, sel, editorReady, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { APP_NAME } from '../shared/brand';
import type { AiStatus } from '../shared/types';

const fact = MOCK_FACTS[0];

test.describe('first run', () => {
  test('a new writer saves a name and lands on the welcome note with its thread', async ({ page, signIn }) => {
    await signIn({ name: 'Ada', keepOnboarding: true });
    await page.goto('/');
    await expect(page).toHaveURL(/\/n\/[^/?]+/);
    await editorReady(page);

    const prompt = page.getByTestId('name-prompt');
    await expect(prompt).toBeVisible();
    await page.getByTestId('name-prompt-input').fill('Ada Lovelace');
    await page.getByTestId('name-prompt-save').click();
    await expect(prompt).toBeHidden();
    await expect
      .poll(async () => (await (await page.request.get('/api/settings')).json()).profile.displayName)
      .toBe('Ada Lovelace');

    // The welcome note: title from brand.ts, the planted sentence underlined.
    await expect(page.locator(sel.title)).toContainText(APP_NAME);
    const anchor = page.locator(sel.anchor).filter({ hasText: 'visible from the Moon' });
    await expect(anchor.first()).toBeVisible();

    // Its margin thread already holds the question, a reply and an answer with a diagram.
    const thread = page.locator(sel.thread).filter({ hasText: fact.question.slice(0, 40) });
    await expect(thread).toBeVisible();
    await anchor.first().click();
    await expect(page.locator(sel.activeAnchor).first()).toBeVisible();
    await expect(thread.locator(sel.diagram)).toBeVisible();

    // The prompt does not come back.
    await page.reload();
    await editorReady(page);
    await expect(page.getByTestId('name-prompt')).toHaveCount(0);
  });

  test('Skip dismisses the name prompt for good', async ({ page, signIn }) => {
    await signIn({ keepOnboarding: true });
    await page.goto('/');
    await editorReady(page);
    await page.getByTestId('name-prompt-skip').click();
    await expect(page.getByTestId('name-prompt')).toHaveCount(0);
    await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).onboarded).toBe(true);
    await page.reload();
    await editorReady(page);
    await expect(page.getByTestId('name-prompt')).toHaveCount(0);
  });

  test('the welcome note is seeded once: "/" reopens it rather than making another', async ({ page, signIn }) => {
    await signIn();
    await page.goto('/');
    await expect(page).toHaveURL(/\/n\//);
    const first = new URL(page.url()).pathname;
    await page.goto('/');
    await expect(page).toHaveURL(/\/n\//);
    expect(new URL(page.url()).pathname).toBe(first);
    const list = await (await page.request.get('/api/notes')).json();
    expect(list.notes).toHaveLength(1);
  });
});

test.describe('AI unavailable', () => {
  test('writing still works and saves, with one calm notice', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await page.route('**/api/ai/status', async (route) => {
      const real = (await (await route.fetch()).json()) as AiStatus;
      await route.fulfill({
        json: { ...real, enabled: false, provider: 'none', message: 'Margin notes are switched off on this server.' },
      });
    });
    await page.route('**/api/ai', (route) =>
      route.fulfill({ status: 503, json: { error: 'ai_unavailable', message: 'Margin notes are switched off on this server.' } }),
    );

    const id = await createNote({ title: 'Offline thinking' });
    await openNote(id);
    const notice = page.locator(sel.aiNotice);
    await expect(notice).toBeVisible();
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('switched off');

    const words = 'The draft keeps going even when nobody is reading along.';
    await typeAtEnd(page, words);
    await expect(page.locator(sel.editor)).toContainText(words);
    await expect(page.locator(sel.saveStatus)).toContainText(/saved/i, { timeout: 10_000 });
    await expect
      .poll(async () => (await (await page.request.get(`/api/notes/${id}/text`)).json()).text as string, { timeout: 10_000 })
      .toContain(words);

    // The notice can be put away; it never covered the editor.
    await notice.getByRole('button').click();
    await expect(notice).toHaveCount(0);
    await typeAtEnd(page, ' Still here.');
    await expect(page.locator(sel.editor)).toContainText('Still here.');
  });
});
