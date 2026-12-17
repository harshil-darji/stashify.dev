// OWNER: S15 library-quickfind. Quick find (create, "Folder / Name", delete + undo), the
// hidden-by-default sidebar, and the library page (A–Z sort, folder chips).
import { test, expect, sel } from './fixtures/test';
import { PAGES } from '../shared/api';

const qfInput = '[data-testid="quick-find-input"]';
const qfItem = '[data-testid="quick-find-item"]';

async function noteIdFromUrl(url: string): Promise<string> {
  const m = /\/n\/([^/?#]+)/.exec(url);
  expect(m, `expected a note url, got ${url}`).not.toBeNull();
  return m![1];
}

test.describe('quick find', () => {
  test('Mod-K, a new name and Enter creates and opens the note', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.library);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.locator(sel.quickFind)).toBeVisible();
    await page.locator(qfInput).fill('Harbour walk notes');
    await expect(page.locator(qfItem).first()).toHaveAttribute('data-kind', 'create');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/n\//);
    await expect(page.locator(sel.quickFind)).toHaveCount(0);
    const id = await noteIdFromUrl(page.url());
    const res = await page.request.get(`/api/notes/${id}`);
    expect(res.ok()).toBeTruthy();
    expect((await res.json()).note.title).toBe('Harbour walk notes');
    await expect(page.locator(sel.title)).toContainText('Harbour walk notes');
  });

  test('"Ideas / Plan" files the new note in the Ideas folder', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.library);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator(qfInput).fill('Ideas / Plan');
    await expect(page.locator(qfItem).first()).toContainText('in Ideas');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/n\//);
    const id = await noteIdFromUrl(page.url());
    const folders = (await (await page.request.get('/api/folders')).json()).folders as { id: string; name: string }[];
    const ideas = folders.find((f) => f.name === 'Ideas');
    expect(ideas).toBeTruthy();
    const note = (await (await page.request.get(`/api/notes/${id}`)).json()).note;
    expect(note.title).toBe('Plan');
    expect(note.folderId).toBe(ideas!.id);
  });

  test('Mod-Backspace deletes the highlighted note, Undo brings it back', async ({ page, signIn, createNote }) => {
    await signIn();
    const id = await createNote({ title: 'Scratch thoughts', markdown: 'Nothing much here.' });
    await page.goto(PAGES.library);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator(qfInput).fill('Scratch thoughts');
    const row = page.locator(`${qfItem}[data-note-id="${id}"]`);
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ControlOrMeta+Backspace');
    await expect(page.locator('[data-testid="lib-toast"]')).toContainText('Scratch thoughts');
    expect((await page.request.get(`/api/notes/${id}`)).status()).toBe(404);
    await page.locator('[data-testid="lib-toast-undo"]').click();
    await expect.poll(async () => (await page.request.get(`/api/notes/${id}`)).status()).toBe(200);
  });

  test('Esc closes quick find', async ({ page, signIn }) => {
    await signIn();
    await page.goto(PAGES.library);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.locator(sel.quickFind)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(sel.quickFind)).toHaveCount(0);
  });
});

test.describe('sidebar', () => {
  test('is hidden by default and opens from its toggle', async ({ page, signIn, createNote }) => {
    await signIn();
    await createNote({ title: 'Lighthouse essay' });
    await page.goto(PAGES.library);
    await expect(page.locator(sel.sidebar)).toHaveCount(0);
    await page.locator('[data-testid="sidebar-toggle"]').click();
    const bar = page.locator(sel.sidebar);
    await expect(bar).toBeVisible();
    await expect(bar.getByText('Lighthouse essay')).toBeVisible();
    await bar.locator('[data-testid="sidebar-new-folder"]').click();
    await bar.locator('[data-testid="sidebar-folder-input"]').fill('Drafts');
    await page.keyboard.press('Enter');
    await expect(bar.locator('[data-testid="sidebar-folder"]')).toContainText(['Drafts']);
  });
});

test.describe('library page', () => {
  test('sorts A–Z and filters by folder chip', async ({ page, signIn, createNote }) => {
    await signIn();
    // Created in this order, so "Edited" order is Cherry, Apple, Banana (newest first).
    await createNote({ title: 'Banana' });
    const appleRes = await page.request.post('/api/notes', { data: { path: 'Fruit / Apple' } });
    expect(appleRes.ok()).toBeTruthy();
    const cherryRes = await page.request.post('/api/notes', { data: { path: 'Fruit / Cherry' } });
    expect(cherryRes.ok()).toBeTruthy();

    await page.goto(PAGES.library);
    const titles = page.locator('[data-testid="library-note"] .lib-row-title');
    await expect(titles).toHaveText(['Cherry', 'Apple', 'Banana']);

    await page.locator('[data-testid="library-sort-title"]').click();
    await expect(titles).toHaveText(['Apple', 'Banana', 'Cherry']);
    await expect(page.locator('[data-testid="library-sort-title"]')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('[data-testid="library-chip"]', { hasText: 'Fruit' }).click();
    await expect(titles).toHaveText(['Apple', 'Cherry']);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fruit');

    // Survives a reload (state lives in the URL).
    await page.reload();
    await expect(titles).toHaveText(['Apple', 'Cherry']);
  });

  test('search narrows the list', async ({ page, signIn, createNote }) => {
    await signIn();
    await createNote({ title: 'Tide tables', markdown: 'High water at noon.' });
    await createNote({ title: 'Garden', markdown: 'Plant the tulips.' });
    await page.goto(PAGES.library);
    await page.locator('[data-testid="library-search"]').fill('tulips');
    await expect(page.locator('[data-testid="library-note"] .lib-row-title')).toHaveText(['Garden']);
  });
});
