// OWNER: S10 note-header. The header row: mode, goal, persona, voice/web toggles, share,
// export and the "only my words" view. Every choice must survive a reload.
import { readFile } from 'node:fs/promises';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { MODE_COPY } from '../web/src/header/copy';
import type { AiStatus } from '../shared/types';

test.describe('note header', () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test('switching to the quiet mode persists across reload', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Mode test', markdown: 'Some words to start with.' });
    await openNote(id);
    const picker = page.locator(sel.modePicker);
    await expect(picker).toHaveAttribute('data-mode', 'auto');
    await expect(picker).toContainText(MODE_COPY.auto.label);

    await picker.click();
    await expect(page.getByRole('menu')).toContainText(MODE_COPY.ask.description);
    const saved = page.waitForResponse((r) => r.url().includes(`/api/notes/${id}`) && r.request().method() === 'PATCH');
    await page.getByTestId('mode-option-ask').click();
    await saved;
    await expect(picker).toHaveAttribute('data-mode', 'ask');

    await page.reload();
    await expect(page.locator(sel.modePicker)).toHaveAttribute('data-mode', 'ask');
    await expect(page.locator(sel.modePicker)).toContainText(MODE_COPY.ask.label);
  });

  test('a goal persists and steers replies into questions', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Goal test' });
    await openNote(id);
    const goal = page.locator(sel.goal);
    await goal.click();
    await expect(page.getByTestId('goal-example').first()).toBeVisible();
    const saved = page.waitForResponse((r) => r.url().includes(`/api/notes/${id}`) && r.request().method() === 'PATCH');
    await goal.fill("Quiz me, don't give me answers");
    await goal.press('Enter');
    await saved;

    await page.reload();
    await expect(page.locator(sel.goal)).toHaveValue("Quiz me, don't give me answers");

    // A margin note on a planted fact, then a reply: the mock answers with a question under a quiz goal.
    await typeAtEnd(page, MOCK_FACTS[0].example);
    const thread = page.locator(sel.thread).first();
    await expect(thread).toBeVisible({ timeout: 8_000 });
    await thread.click();
    await thread.locator(sel.threadReply).click();
    await page.keyboard.type('I think it is wide enough');
    await page.keyboard.press('Enter');
    const last = thread.locator(sel.aiText).last();
    await expect(thread.locator(sel.aiText)).toHaveCount(2, { timeout: 8_000 });
    await expect(last).toHaveText(/\?\s*$/);
  });

  test('picking a persona persists', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Persona test' });
    await openNote(id);
    const picker = page.locator(sel.personaPicker);
    await picker.click();
    const options = page.locator('[data-testid^="persona-option-"]');
    await expect(options.nth(1)).toBeVisible();
    const name = (await options.nth(1).locator('.hdr-item-title').textContent())!.trim();
    const personaId = (await options.nth(1).getAttribute('data-testid'))!.replace('persona-option-', '');
    const saved = page.waitForResponse((r) => r.url().includes(`/api/notes/${id}`) && r.request().method() === 'PATCH');
    await options.nth(1).click();
    await saved;
    await expect(picker).toContainText(name);

    await page.reload();
    await expect(page.locator(sel.personaPicker)).toContainText(name);
    await expect(page.locator(sel.personaPicker)).toHaveAttribute('data-persona-id', personaId);
  });

  test('voice and web toggles persist', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Toggle test' });
    await openNote(id);
    const voice = page.locator(sel.voiceToggle);
    await expect(voice).toHaveAttribute('aria-pressed', 'false');
    const saved = page.waitForResponse((r) => r.url().includes(`/api/notes/${id}`) && r.request().method() === 'PATCH');
    await voice.click();
    await saved;
    await page.reload();
    await expect(page.locator(sel.voiceToggle)).toHaveAttribute('aria-pressed', 'true');
  });

  test('the web toggle is disabled with a reason when the server has no web search', async ({ page, createNote, openNote }) => {
    await page.route('**/api/ai/status', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as AiStatus;
      await route.fulfill({ response: res, json: { ...body, webSearch: false } });
    });
    const id = await createNote({ title: 'No web' });
    await openNote(id);
    const web = page.locator(sel.webToggle);
    await expect(web).toBeDisabled();
    await expect(web).toHaveAttribute('aria-pressed', 'false');
    const reason = page.locator(`[id="${await web.getAttribute('aria-describedby')}"]`);
    await expect(reason).toContainText(/web/i);
    await web.focus();
    await expect(reason).toBeVisible();
  });

  test('export Markdown downloads a .md file containing the title', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Export check', markdown: '| a | b |\n|---|---|\n| 1 | 2 |\n\nA paragraph.' });
    await openNote(id);
    await page.getByTestId('header-more').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('header-export-md').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.md$/);
    const text = await readFile((await file.path())!, 'utf8');
    expect(text).toContain('Export check');
  });

  test('share opens the share dialog', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Share test' });
    await openNote(id);
    await page.locator(sel.shareButton).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('"Only my words" hides margin notes and anchors, per note, across reload', async ({ page, createNote, openNote }) => {
    const id = await createNote({ title: 'Words only' });
    await openNote(id);
    await typeAtEnd(page, MOCK_FACTS[2].example);
    await expect(page.locator(sel.thread).first()).toBeVisible({ timeout: 8_000 });
    await expect(page.locator(sel.anchor).first()).toBeVisible();

    await page.getByTestId('header-more').click();
    await page.getByTestId('header-words-only').click();
    await expect(page.getByTestId('words-only-chip')).toBeVisible();
    await expect(page.locator(sel.thread).first()).toBeHidden();
    const deco = await page.locator(sel.anchor).first().evaluate((el) => getComputedStyle(el).textDecorationLine);
    expect(deco).toBe('none');

    await page.reload();
    await expect(page.getByTestId('words-only-chip')).toBeVisible();
    await expect(page.locator(sel.thread).first()).toBeHidden();

    // Another note is not affected.
    const other = await createNote({ title: 'Other' });
    await openNote(other);
    await expect(page.getByTestId('words-only-chip')).toHaveCount(0);

    await openNote(id);
    await page.getByRole('button', { name: 'Show notes' }).click();
    await expect(page.locator(sel.thread).first()).toBeVisible();
  });
});
