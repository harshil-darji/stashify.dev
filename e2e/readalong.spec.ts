// OWNER: S08 readalong-client. Read-along against the real server (mock AI provider).
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import type { Page } from '@playwright/test';
import { MOCK_FACTS } from '../shared/ai';
import { AI_CALL_NAME } from '../shared/brand';

const FACT = MOCK_FACTS[0];

/** Paste HTML + plain text into the editor through a real ClipboardEvent. */
async function pasteParagraphs(page: Page, paras: string[]): Promise<void> {
  await page.locator(sel.editor).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.evaluate(
    ({ selector, paras }) => {
      const el = document.querySelector(selector) as HTMLElement;
      const dt = new DataTransfer();
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      dt.setData('text/html', paras.map((p) => `<p>${esc(p)}</p>`).join(''));
      dt.setData('text/plain', paras.join('\n\n'));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { selector: sel.editor, paras },
  );
}

test.describe('read-along', () => {
  test('a planted fact gets a margin question; a dull sentence gets silence', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Read along' });
    await openNote(id);

    await typeAtEnd(page, 'I went for a walk by the river this morning and it was calm.');
    await page.waitForTimeout(4000);
    await expect(page.locator(sel.thread)).toHaveCount(0);

    await page.keyboard.press('Enter');
    await page.keyboard.type(FACT.example, { delay: 5 });
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator(sel.aiText).first()).toContainText(FACT.question.slice(0, 20));
    await expect(page.locator(sel.anchor).first()).toContainText('Great Wall');
  });

  test('a 120-paragraph paste is read through; the fact at paragraph 60 gets its note', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Long paste' });
    await openNote(id);
    const paras = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1} describes an ordinary afternoon in plain words.`);
    paras[59] = FACT.example;
    await pasteParagraphs(page, paras);
    await expect(page.locator(`${sel.editor} p`, { hasText: 'Paragraph 120 describes' })).toHaveCount(1);
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator(sel.anchor).first()).toContainText('visible from the Moon');
  });

  test('"Only when asked": a fact gets no note, but calling the AI by name gets an answer', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Ask only' });
    const r = await page.request.patch(`/api/notes/${id}`, { data: { readMode: 'ask' } });
    expect(r.ok()).toBeTruthy();
    await openNote(id);

    await typeAtEnd(page, FACT.example);
    await page.waitForTimeout(4000);
    await expect(page.locator(sel.thread)).toHaveCount(0);

    await page.keyboard.press('Enter');
    await page.keyboard.type(`${AI_CALL_NAME}, why?`, { delay: 5 });
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator(sel.anchor).first()).toContainText(`${AI_CALL_NAME}, why?`);
  });

  test('Mod-Enter on a selection asks about it', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Selection', markdown: 'Rivers carry sediment downstream over long stretches of time.' });
    const r = await page.request.patch(`/api/notes/${id}`, { data: { readMode: 'ask' } });
    expect(r.ok()).toBeTruthy();
    await openNote(id);
    await page.locator(`${sel.editor} p`).first().dblclick(); // selects a word
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 5000 });
  });

  test('AI over its limit or down: writing continues and one calm notice shows', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Offline AI' });
    await page.route('**/api/ai', (route) =>
      route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'limit', message: 'Limit reached for now.' }) }),
    );
    await openNote(id);
    await typeAtEnd(page, FACT.example);
    await expect(page.locator(sel.aiNotice)).toBeVisible({ timeout: 5000 });
    await page.keyboard.type(' Still typing after the notice.', { delay: 5 });
    await expect(page.locator(sel.editor)).toContainText('Still typing after the notice.');
    await expect(page.locator(sel.thread)).toHaveCount(0);
  });
});
