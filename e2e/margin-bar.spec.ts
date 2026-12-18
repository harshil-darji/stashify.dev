// The margin bar: "N notes lost their sentence" and "Show resolved (N)" stay in view at the
// top of the margin however far down the note you are writing. Runs with AI_PROVIDER=mock.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

const [WALL, SEARCH, BOIL] = MOCK_FACTS.map((f) => f.example);

async function setPlacement(page: Page, placement: 'both' | 'right' | 'marks') {
  const r = await page.request.patch('/api/settings', { data: { prefs: { placement } } });
  expect(r.ok()).toBeTruthy();
}

/** Select `word` inside the underline whose quote contains `inQuote`. */
async function selectWordIn(page: Page, inQuote: string, word: string) {
  await page.evaluate(
    ([q, w]) => {
      const anchor = [...document.querySelectorAll('.ProseMirror .anchor')].find((a) => (a.textContent ?? '').includes(q));
      if (!anchor) throw new Error(`no anchor with ${q}`);
      const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = (n.nodeValue ?? '').indexOf(w);
        if (i >= 0) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + w.length);
          const s = window.getSelection()!;
          s.removeAllRanges();
          s.addRange(range);
          return;
        }
      }
      throw new Error(`word not found: ${w}`);
    },
    [inQuote, word],
  );
}

/** A long note with two resolved notes and one note that lost its sentence. */
async function longNoisyNote(page: Page, fx: { signIn: () => Promise<unknown>; createNote: (o?: { title?: string }) => Promise<string>; openNote: (id: string) => Promise<void> }) {
  await fx.signIn();
  await setPlacement(page, 'right');
  const id = await fx.createNote({ title: 'A long note' });
  await fx.openNote(id);
  for (const fact of [WALL, SEARCH]) {
    const before = await page.locator(sel.thread).count();
    await typeAtEnd(page, fact);
    await page.keyboard.press('Enter');
    await expect(page.locator(sel.thread)).toHaveCount(before + 1, { timeout: 15_000 });
  }
  await page.getByTestId('margin-menu').click();
  await page.getByTestId('margin-resolve-all').click();
  await expect(page.getByTestId('margin-resolved-toggle')).toHaveText('Show resolved (2)');

  await typeAtEnd(page, BOIL);
  await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(800); // let the typing settle into its own undo step
  await selectWordIn(page, 'boils', '50');
  await page.keyboard.type('100');
  await expect(page.getByTestId('margin-lost-toggle')).toHaveText('1 note lost its sentence');

  await page.keyboard.press('ControlOrMeta+End');
  for (let i = 1; i <= 40; i++) {
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(`Paragraph ${i}: the note keeps going so the first lines are long gone from view.`);
  }
  return id;
}

test.describe('the margin bar', () => {
  test('lost and resolved notes stay in view at the top of the margin while you write further down', async ({ page, signIn, createNote, openNote }) => {
    await longNoisyNote(page, { signIn, createNote, openNote });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(600);

    const lost = page.getByTestId('margin-lost-toggle');
    const resolved = page.getByTestId('margin-resolved-toggle');
    await expect(lost).toBeInViewport();
    await expect(resolved).toBeInViewport();

    const editor = (await page.locator(sel.editor).boundingBox())!;
    const bar = (await page.getByTestId('margin-bar').boundingBox())!;
    expect(bar.y).toBeLessThan(140); // just under the top bar
    expect(bar.x).toBeGreaterThan(editor.x + editor.width); // in the right margin, not over the text

    // The list opens from there and works without scrolling back up.
    await lost.click();
    await expect(page.locator('.margin-lost-item')).toHaveCount(1);
    await expect(page.getByTestId('margin-lost-dismiss-all')).toBeInViewport();
    await page.getByTestId('margin-lost-dismiss-all').click();
    await expect(lost).toHaveCount(0);

    await resolved.click();
    await expect(resolved).toHaveText('Hide resolved');
    await expect(resolved).toBeInViewport();
  });

  test('on a narrow screen the bar sits in the bottom corner, still in view', async ({ page, signIn, createNote, openNote }) => {
    await longNoisyNote(page, { signIn, createNote, openNote });
    await page.setViewportSize({ width: 412, height: 860 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    const bar = page.getByTestId('margin-bar');
    await expect(bar).toHaveClass(/margin-bar--corner/);
    await expect(page.getByTestId('margin-resolved-toggle')).toBeInViewport();
    const box = (await bar.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(860 - 120);
  });
});
