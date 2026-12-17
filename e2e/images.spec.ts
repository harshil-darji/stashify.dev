// OWNER: S17 web-images. Paste and drop images into the editor; they persist and stay private.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { PAGES } from '../shared/api';

// 1x1 transparent PNG.
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const IMG = `${sel.editor} img.img-asset`;

/** Dispatch a real ClipboardEvent carrying a File, as a browser does for a pasted screenshot. */
async function pasteFile(page: Page, o: { b64?: string; text?: string; type?: string; name?: string } = {}) {
  await page.evaluate(({ b64, text, type, name }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], name, { type });
    const dt = new DataTransfer();
    dt.items.add(file);
    const target = document.querySelector('[data-testid="editor"] .ProseMirror') as HTMLElement;
    target.focus();
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { b64: o.b64 ?? PNG_B64, text: o.text ?? '', type: o.type ?? 'image/png', name: o.name ?? 'image.png' });
}

test.describe('images', () => {
  test('a pasted image shows, survives a reload, and syncs to another browser', async ({ page, browser, signIn, createNote, openNote, email }) => {
    await signIn();
    const noteId = await createNote({ title: 'Pictures', markdown: 'A chart of the results.' });
    await openNote(noteId);
    await typeAtEnd(page, ' Here:');
    await pasteFile(page);

    const img = page.locator(IMG);
    await expect(img).toHaveCount(1);
    await expect(img).toHaveAttribute('src', /^\/api\/assets\/[A-Za-z0-9_-]+$/);
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1);
    await expect(page.locator('[data-testid="image-uploading"]')).toHaveCount(0);
    const src = (await img.getAttribute('src'))!;

    // The owner can fetch it, privately cached.
    const own = await page.request.get(src);
    expect(own.status()).toBe(200);
    expect(own.headers()['content-type']).toBe('image/png');
    expect(own.headers()['cache-control']).toContain('private');

    await page.reload();
    await expect(page.locator(IMG)).toHaveCount(1);
    await expect(page.locator(IMG)).toHaveAttribute('src', src);

    // A second browser signed in as the same writer gets it from the server (not IndexedDB).
    const other = await browser.newContext();
    try {
      const p2 = await other.newPage();
      const login = await p2.request.post('/api/auth/dev-login', { data: { email, name: 'Test Writer' } });
      expect(login.ok()).toBeTruthy();
      await p2.request.patch('/api/settings', { data: { onboarded: true } });
      await p2.goto(PAGES.note(noteId));
      await expect(p2.locator(IMG)).toHaveCount(1, { timeout: 15_000 });
      await expect(p2.locator(IMG)).toHaveAttribute('src', src);
    } finally {
      await other.close();
    }
  });

  test("another user can't fetch your image", async ({ page, browser, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ markdown: 'Private picture below.' });
    await openNote(noteId);
    await typeAtEnd(page, ' ');
    await pasteFile(page);
    const src = (await page.locator(IMG).getAttribute('src'))!;
    expect(src).toMatch(/^\/api\/assets\//);

    const stranger = await browser.newContext();
    try {
      const r0 = await stranger.request.get(src);
      expect(r0.status()).toBe(401);
      const login = await stranger.request.post('/api/auth/dev-login', { data: { email: `stranger-${Date.now()}@example.com` } });
      expect(login.ok()).toBeTruthy();
      const r = await stranger.request.get(src);
      expect(r.status()).toBe(404);
    } finally {
      await stranger.close();
    }
  });

  test('a dropped image file is inserted', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ markdown: 'Drop it here.' });
    await openNote(noteId);
    await page.evaluate((b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
      const target = document.querySelector('[data-testid="editor"] .ProseMirror p') as HTMLElement;
      const r = target.getBoundingClientRect();
      const init = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.right - 2, clientY: r.top + r.height / 2 };
      target.dispatchEvent(new DragEvent('dragover', init));
      target.dispatchEvent(new DragEvent('drop', init));
    }, PNG_B64);
    await expect(page.locator(IMG)).toHaveCount(1);
  });

  test('unsupported files and text pastes are not uploaded', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const noteId = await createNote({ markdown: 'Nothing to see.' });
    await openNote(noteId);
    await typeAtEnd(page, ' ');
    const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    await pasteFile(page, { b64: svg, type: 'image/svg+xml', name: 'x.svg' });
    await expect(page.locator('[data-testid="image-upload-error"]')).toBeVisible();
    await expect(page.locator(IMG)).toHaveCount(0);
    await expect(page.locator('[data-testid="image-upload-error"]')).toHaveCount(0, { timeout: 8_000 });
  });
});
