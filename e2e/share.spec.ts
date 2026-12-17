// OWNER: S16 share-export. Share a note with its margin notes, read it signed-out, revoke it;
// export Markdown with a GFM table.
import { readFileSync } from 'node:fs';
import { test, expect, sel } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { APP_NAME } from '../shared/brand';
import type { NoteTextResponse } from '../shared/api';

const FACT = MOCK_FACTS[0];
const MARKDOWN = `${FACT.example}\n\nA calm second paragraph.\n\n| Thing | Width |\n| --- | --- |\n| Wall | 6 m |\n`;

test('share with margin notes, read signed-out, then revoke', async ({ page, browser, signIn, createNote, openNote }) => {
  await signIn();
  const noteId = await createNote({ title: 'Seen from the Moon', markdown: MARKDOWN });

  // Plant a margin note deterministically through the read task (mock provider).
  const text = (await (await page.request.get(`/api/notes/${noteId}/text`)).json()) as NoteTextResponse;
  const target = text.blocks.find((b) => b.text.includes(FACT.example))!;
  const ai = await page.request.post('/api/ai', {
    data: { task: 'read', noteId, requestId: 'e2e-share', title: text.title, noteText: text.text, targets: [{ blockId: target.blockId, text: target.text }] },
  });
  expect(ai.ok()).toBeTruthy();

  await openNote(noteId);
  await page.locator(sel.shareButton).click();
  const dialog = page.getByTestId('share-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('share-with-thoughts').check();
  await dialog.getByTestId('share-create').click();
  const urlInput = dialog.getByTestId('share-url');
  await expect(urlInput).toHaveValue(/\/s\/[A-Za-z0-9_-]{32}$/);
  const path = new URL(await urlInput.inputValue()).pathname;

  // A fresh, signed-out browser context.
  const stranger = await browser.newContext();
  const reader = await stranger.newPage();
  await reader.goto(path);
  await expect(reader.getByRole('heading', { level: 1, name: 'Seen from the Moon' })).toBeVisible();
  await expect(reader.getByText('A calm second paragraph.')).toBeVisible();
  await expect(reader.locator('.shr-anchor').first()).toContainText('visible from the Moon');
  await expect(reader.getByTestId('share-note').first()).toContainText(FACT.question.slice(0, 30));
  await expect(reader.locator('table')).toContainText('Wall');
  await expect(reader.locator('[contenteditable="true"]')).toHaveCount(0);
  await expect(reader.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(reader.getByTestId('share-make-your-own')).toBeVisible();
  await expect(reader.getByText(APP_NAME).first()).toBeVisible();
  // Nothing private: the reader is not signed in and sees no editor chrome.
  expect((await (await reader.request.get('/api/auth/me')).json()).user).toBeNull();

  // Stop sharing: the link dies.
  await dialog.getByTestId('share-revoke').click();
  await expect(dialog.getByTestId('share-create')).toBeVisible();
  await reader.reload();
  await expect(reader.getByText('This link isn’t active.')).toBeVisible();
  await stranger.close();
});

test('export Markdown keeps a GFM table', async ({ page, signIn, createNote, openNote }) => {
  await signIn();
  const noteId = await createNote({ title: 'Table export', markdown: MARKDOWN });
  await openNote(noteId);
  await page.locator(sel.shareButton).click();
  const dialog = page.getByTestId('share-dialog');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByTestId('export-markdown').click()]);
  expect(download.suggestedFilename()).toBe('table-export.md');
  const md = readFileSync((await download.path())!, 'utf8');
  expect(md).toContain('# Table export');
  expect(md).toContain('| Thing | Width |\n| --- | --- |\n| Wall | 6 m |');
  expect(md).toContain(FACT.example);
});
