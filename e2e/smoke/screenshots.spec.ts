// OWNER: S20 e2e-harness. Visual sanity: full-page screenshots of the key screens, saved to
// docs/screenshots/ (committed with the PR; override with SCREENSHOT_DIR). Only seeded fake
// data: example.com users with made-up names and the mock AI's planted facts.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Page } from '@playwright/test';
import { test, expect, sel, editorReady, typeAtEnd } from '../fixtures/test';
import { answerNamePrompt, openThread, anchorFor, askChat, replyInThread, threadWith } from '../fixtures/ui';
import { MOCK_FACTS } from '../../shared/ai';
import { PAGES, ROUTES } from '../../shared/api';

const DIR = process.env.SCREENSHOT_DIR ?? join(process.cwd(), 'docs', 'screenshots');
const BOILING = MOCK_FACTS.find((f) => f.id === 'boiling')!;
const WALL = MOCK_FACTS[0];

const SAMPLE_NOTE = [
  '## Why bread rises',
  '',
  'Yeast eats the sugars in flour and gives off carbon dioxide. The gluten network traps the gas, so the dough puffs up.',
  '',
  '- Warm water speeds the yeast up',
  '- Salt slows it down',
  '- Time builds flavour',
].join('\n');

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  // Let fonts and the ink-in settle.
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: join(DIR, `${name}.png`), fullPage: true, animations: 'disabled' });
}

test.describe('screenshots', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  });

  test('sign-in page', async ({ page }) => {
    await page.goto(PAGES.signin);
    await expect(page.getByRole('textbox').first()).toBeVisible();
    await shot(page, 'signin');
  });

  test('first run: name prompt and welcome note', async ({ page, signIn }) => {
    await signIn({ email: 'ada.writer@example.com', name: 'Ada Writer', keepOnboarding: true });
    await page.goto(PAGES.home);
    await page.waitForURL(/\/n\//);
    await editorReady(page);
    const prompt = page.locator('[data-testid="name-prompt"]');
    if (await prompt.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) {
      await shot(page, 'first-run-name-prompt');
    }
    await answerNamePrompt(page, { waitMs: 2_000 });
    await openThread(threadWith(page, WALL.question.slice(0, 40)));
    await expect(threadWith(page, WALL.question.slice(0, 40)).locator(sel.diagram)).toBeVisible();
    await shot(page, 'welcome-note');
  });

  test('desktop note with margin question, reply and side chat', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    const id = await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(`I timed the kettle this morning. ${BOILING.example}`, { delay: 2 });
    const thread = threadWith(page, BOILING.question.slice(0, 40));
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(anchorFor(page, BOILING.example).first()).toBeVisible();
    await page.locator(sel.title).click(); // move the caret out of the body
    await shot(page, 'note-margin');

    await replyInThread(thread, 'I read 50 off a cooking thermometer.');
    await expect(thread.locator(sel.aiText)).toHaveCount(2, { timeout: 10_000 });
    await shot(page, 'note-thread-reply');

    const answer = await askChat(page, 'Can you find the error in this note?');
    // Wait for the whole answer, not the "Thinking…" placeholder.
    await expect(page.locator(sel.chatPanel).getByRole('button', { name: /^stop/i })).toBeHidden({ timeout: 15_000 });
    await expect(answer).not.toHaveText(/^\s*Thinking/i);
    await shot(page, 'side-chat');
  });

  test('dark mode', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn({ email: 'noor.haddad@example.com', name: 'Noor Haddad' });
    await api.patchSettings({ prefs: { theme: 'dark' } });
    const id = await createNote({ title: 'Evening pages', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(WALL.example, { delay: 2 });
    await expect(threadWith(page, WALL.question.slice(0, 40))).toBeVisible({ timeout: 10_000 });
    await page.locator(sel.title).click();
    await shot(page, 'note-dark');
  });

  test('settings', async ({ page, signIn, api }) => {
    await signIn({ email: 'lee.park@example.com', name: 'Lee Park' });
    await api.patchSettings({ displayName: 'Lee Park' });
    await page.request.post(ROUTES.memory, { data: { text: 'I teach 9th grade biology.' } });
    await page.goto(PAGES.settings());
    await expect(page.locator('[data-testid="settings-dialog"]').or(page.getByRole('dialog')).first()).toBeVisible();
    await shot(page, 'settings');
  });

  test('library', async ({ page, signIn, createNote }) => {
    await signIn({ email: 'jo.bauer@example.com', name: 'Jo Bauer' });
    await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await createNote({ title: 'Reading list', markdown: 'Books to finish before spring.' });
    await createNote({ title: 'Trip ideas', markdown: 'A slow week on the coast, mostly walking.' });
    await page.goto(PAGES.library);
    await expect(page.getByText('Reading list').first()).toBeVisible();
    await shot(page, 'library');
  });

  test('public share page', async ({ page, browser, baseURL, signIn, createNote, openNote }) => {
    await signIn({ email: 'mira.costa@example.com', name: 'Mira Costa' });
    const id = await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(BOILING.example, { delay: 2 });
    await expect(threadWith(page, BOILING.question.slice(0, 40))).toBeVisible({ timeout: 10_000 });
    // Let the edit reach the server before sharing.
    await expect.poll(async () => ((await (await page.request.get(ROUTES.noteText(id))).json()) as { text: string }).text, { timeout: 15_000 }).toContain(BOILING.example);
    const r = await page.request.post(ROUTES.noteShare(id), { data: { withThoughts: true } });
    expect(r.ok()).toBeTruthy();
    const { url } = (await r.json()) as { url: string };
    const anon = await browser.newContext({ baseURL, reducedMotion: 'reduce' });
    try {
      const pub = await anon.newPage();
      await pub.goto(url);
      await expect(pub.getByText(BOILING.example).first()).toBeVisible();
      await shot(pub, 'share-public');
    } finally {
      await anon.close();
    }
  });

  test('phone: inline cards under the sentence', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL, reducedMotion: 'reduce' });
    try {
      const page = await ctx.newPage();
      const login = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'kai.moreno@example.com', name: 'Kai Moreno' } });
      expect(login.ok()).toBeTruthy();
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      const created = await page.request.post(ROUTES.notes, { data: { title: 'Pocket notes', markdown: SAMPLE_NOTE } });
      const id = ((await created.json()) as { note: { id: string } }).note.id;
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await typeAtEnd(page, '');
      await page.keyboard.press('Enter');
      await page.keyboard.type(BOILING.example, { delay: 2 });
      await expect(page.locator(sel.thread).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 });
      await page.locator(sel.title).click();
      await shot(page, 'phone-inline-cards');
    } finally {
      await ctx.close();
    }
  });
});
