// Resizable panes and the layout at phone, tablet and desktop sizes. Runs with AI_PROVIDER=mock.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

const [WALL] = MOCK_FACTS.map((f) => f.example);

async function setPlacement(page: Page, placement: 'both' | 'right' | 'marks') {
  const r = await page.request.patch('/api/settings', { data: { prefs: { placement } } });
  expect(r.ok()).toBeTruthy();
}

/** Drag a grip sideways by `dx` with the mouse. */
async function drag(page: Page, testId: string, dx: number) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 300);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + (dx * i) / 6, y);
  await page.mouse.up();
}

const widthOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().width));

/** Nothing on the page reaches past the right edge of the window. */
async function noSideScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(1);
}

async function openSidebar(page: Page) {
  if (await page.locator(sel.sidebar).isVisible()) return;
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator(sel.sidebar)).toBeVisible();
}

test.describe('resizable panes', () => {
  test('the sidebar resizes from its edge and keeps its width after a reload', async ({ page, signIn, createNote, openNote }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn();
    await openNote(await createNote({ title: 'Panes' }));
    await openSidebar(page);
    expect(await widthOf(page, sel.sidebar)).toBe(264);

    await drag(page, 'resize-sidebar', 90);
    await expect.poll(() => widthOf(page, sel.sidebar)).toBe(354);
    await expect(page.getByTestId('resize-sidebar')).toHaveAttribute('aria-valuenow', '354');

    await page.reload();
    await openSidebar(page);
    expect(await widthOf(page, sel.sidebar)).toBe(354);

    // Double-click puts it back.
    await page.getByTestId('resize-sidebar').dblclick();
    await expect.poll(() => widthOf(page, sel.sidebar)).toBe(264);
  });

  test('the side chat resizes and the margin notes move out of its way', async ({ page, signIn, createNote, openNote }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await signIn();
    await setPlacement(page, 'right');
    await openNote(await createNote({ title: 'Chat width' }));
    await typeAtEnd(page, WALL);
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
    await page.locator(sel.chatButton).click();
    await expect(page.locator(sel.chatPanel)).toBeVisible();
    expect(await widthOf(page, sel.chatPanel)).toBe(400);

    await drag(page, 'resize-chat', -120);
    await expect.poll(() => widthOf(page, sel.chatPanel)).toBe(520);

    // The card still sits fully left of the chat, never under it.
    const chat = (await page.locator(sel.chatPanel).boundingBox())!;
    await expect.poll(async () => {
      const card = (await page.locator(sel.thread).first().boundingBox())!;
      return card.x + card.width <= chat.x + 1;
    }).toBe(true);
    await noSideScroll(page);
  });

  test('the margin notes get wider from the margin edge, and the keyboard works too', async ({ page, signIn, createNote, openNote }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await signIn();
    await setPlacement(page, 'right');
    await openNote(await createNote({ title: 'Margin width' }));
    await typeAtEnd(page, WALL);
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
    const before = await widthOf(page, sel.thread);
    expect(before).toBeLessThanOrEqual(264);

    await drag(page, 'resize-margin', 80);
    await expect.poll(() => widthOf(page, sel.thread)).toBeGreaterThan(before + 40);

    const grip = page.getByTestId('resize-margin');
    await grip.focus();
    await page.keyboard.press('Home');
    await expect.poll(() => widthOf(page, sel.thread)).toBe(before);
    await noSideScroll(page);
  });
});

test.describe('layout at every size', () => {
  const sizes = [
    { name: 'phone', width: 390, height: 844, grips: false },
    { name: 'tablet portrait', width: 768, height: 1024, grips: true },
    { name: 'tablet landscape', width: 1024, height: 768, grips: true },
    { name: 'desktop', width: 1440, height: 900, grips: true },
  ];
  for (const s of sizes) {
    test(`${s.name} (${s.width}px): text, sidebar and chat all fit`, async ({ page, signIn, createNote, openNote }) => {
      await page.setViewportSize({ width: s.width, height: s.height });
      await signIn();
      await openNote(await createNote({ title: `Layout ${s.width}` }));
      await typeAtEnd(page, WALL);
      await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator(sel.thread).first()).toBeVisible();
      await noSideScroll(page);

      // The editor stays readable: at least most of the window, or the full column.
      const ed = (await page.locator(sel.editor).boundingBox())!;
      expect(ed.x).toBeGreaterThanOrEqual(0);
      expect(ed.x + ed.width).toBeLessThanOrEqual(s.width);
      expect(ed.width).toBeGreaterThan(Math.min(520, s.width - 80));

      await openSidebar(page);
      const sb = (await page.locator(sel.sidebar).boundingBox())!;
      expect(sb.x + sb.width).toBeLessThanOrEqual(s.width);
      await expect(page.getByTestId('resize-sidebar')).toBeVisible({ visible: s.grips });
      await page.keyboard.press('Escape');

      await page.locator(sel.chatButton).click();
      // Wait for the slide-in to finish, then the drawer sits inside the window.
      await expect.poll(async () => {
        const c = (await page.locator(sel.chatPanel).boundingBox())!;
        return c.x >= 0 && c.x + c.width <= s.width + 1;
      }).toBe(true);
      await expect(page.locator(sel.chatInput)).toBeInViewport();
      await expect(page.getByTestId('resize-chat')).toBeVisible({ visible: s.grips });
      await noSideScroll(page);
    });
  }
});
