// OWNER: S03 notes-sync. No data loss: concurrent writers merge, offline edits survive a reload.
import { test, expect, sel, editorReady, typeAtEnd } from './fixtures/test';
import { PAGES } from '../shared/api';
import type { Page } from '@playwright/test';

const serverText = async (page: Page, noteId: string): Promise<string> => {
  const r = await page.request.get(`/api/notes/${noteId}/text`);
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { text: string }).text;
};

test.describe('sync', () => {
  test('two windows (separate browsers) typing at once both keep their text', async ({ page, browser, email, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ title: 'Together', markdown: 'Shared opening line.' });

    // a second, separate browser context signed in as the same writer (no shared IndexedDB or tabs channel)
    const other = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
    const login = await other.request.post('/api/auth/dev-login', { data: { email, name: 'Test Writer' } });
    expect(login.ok()).toBeTruthy();
    await other.request.patch('/api/settings', { data: { onboarded: true } });
    const page2 = await other.newPage();

    await openNote(noteId);
    await page2.goto(PAGES.note(noteId));
    await editorReady(page2);

    await Promise.all([
      typeAtEnd(page, ' Typed in window one.'),
      typeAtEnd(page2, ' Typed in window two.'),
    ]);

    for (const p of [page, page2]) {
      await expect(p.locator(sel.editor)).toContainText('Typed in window one.', { timeout: 10_000 });
      await expect(p.locator(sel.editor)).toContainText('Typed in window two.', { timeout: 10_000 });
    }
    await expect.poll(() => serverText(page, noteId), { timeout: 10_000 }).toContain('Typed in window one.');
    await expect.poll(() => serverText(page, noteId), { timeout: 10_000 }).toContain('Typed in window two.');

    await page.reload();
    await editorReady(page);
    await expect(page.locator(sel.editor)).toContainText('Typed in window one.');
    await expect(page.locator(sel.editor)).toContainText('Typed in window two.');
    await other.close();
  });

  test('two tabs of one browser merge instantly', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ title: 'Tabs', markdown: 'Tab start.' });
    await openNote(noteId);
    const tab2 = await context.newPage();
    await tab2.goto(PAGES.note(noteId));
    await editorReady(tab2);
    await typeAtEnd(page, ' From the first tab.');
    await typeAtEnd(tab2, ' From the second tab.');
    for (const p of [page, tab2]) {
      await expect(p.locator(sel.editor)).toContainText('From the first tab.');
      await expect(p.locator(sel.editor)).toContainText('From the second tab.');
    }
    await expect(page.locator(sel.saveStatus)).toContainText('Saved', { timeout: 10_000 });
    await expect.poll(() => serverText(page, noteId)).toContain('From the second tab.');
  });

  test('offline: says "Saved on this device", survives a reload, syncs when back', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ title: 'Train', markdown: 'Before the tunnel.' });
    await openNote(noteId);
    await expect(page.locator(sel.saveStatus)).not.toContainText('Saving', { timeout: 10_000 });

    await context.setOffline(true);
    await typeAtEnd(page, ' Written underground.');
    await expect(page.locator(sel.saveStatus)).toContainText('Saved on this device', { timeout: 10_000 });

    // Reload with the server still unreachable for saves: the page shell and the stale note load,
    // but every sync fails, so the text can only come from IndexedDB.
    await page.route('**/api/notes/*/sync', (route) => route.abort('internetdisconnected'));
    // The page makes a last-chance push as it unloads (a keepalive fetch on pagehide). Playwright
    // can't stop a request sent while a document unloads (page.route, context.route and setOffline
    // all miss it), so fail /sync in this document at fetch() itself, the way a dead network would.
    await page.evaluate(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return /\/api\/notes\/[^/]+\/sync/.test(url) ? Promise.reject(new TypeError('Failed to fetch')) : realFetch(input, init);
      };
    });
    await context.setOffline(false);
    page.once('dialog', (d) => void d.accept()); // the leave-page guard may ask; leaving is safe
    await page.reload();
    await editorReady(page);
    await expect(page.locator(sel.editor)).toContainText('Written underground.');
    expect(await serverText(page, noteId)).not.toContain('Written underground.');

    // back online
    await page.unroute('**/api/notes/*/sync');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => serverText(page, noteId), { timeout: 15_000 }).toContain('Written underground.');
    await expect(page.locator(sel.saveStatus)).toContainText('Saved', { timeout: 10_000 });
    await expect(page.locator(sel.saveStatus)).not.toContainText('this device');
  });

  test('a note deleted in another window offers Restore and keeps the words', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ title: 'Doomed', markdown: 'Still here.' });
    await openNote(noteId);
    await page.request.delete(`/api/notes/${noteId}`);
    await typeAtEnd(page, ' After the delete.');
    await expect(page.locator(sel.saveStatus)).toContainText('deleted in another window', { timeout: 15_000 });
    await expect(page.locator(sel.editor)).toContainText('After the delete.');
    await page.locator(sel.saveStatus).getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => serverText(page, noteId), { timeout: 15_000 }).toContain('After the delete.');
  });
});
