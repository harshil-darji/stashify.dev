// OWNER: S07 anchoring-margin. Phone (Pixel 7 project): threads render as inline cards right
// under their paragraph, inside the column, and tapping the underline activates the card.
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

const FACT = MOCK_FACTS[0].example;

test('the card renders inline under the paragraph', async ({ page, signIn, createNote, openNote }) => {
  await signIn();
  const id = await createNote({ title: 'On the phone' });
  await openNote(id);
  await typeAtEnd(page, `Notes from the trip. ${FACT}`);
  await page.keyboard.press('Enter');
  await page.keyboard.type('A second paragraph follows here.', { delay: 5 });

  const anchor = page.locator(sel.anchor).first();
  await expect(anchor).toBeVisible({ timeout: 10_000 });
  const inline = page.locator('.ProseMirror .anchor-inline').first();
  const card = inline.locator(sel.thread);
  await expect(card).toBeVisible();
  await expect(page.locator('.margin-slot')).toHaveCount(0);

  // Directly after the anchored paragraph, before the next one, within the column.
  const placement = await inline.evaluate((el) => ({
    prev: el.previousElementSibling?.textContent ?? '',
    next: el.nextElementSibling?.textContent ?? '',
  }));
  expect(placement.prev).toContain('visible from the Moon');
  expect(placement.next).toContain('A second paragraph');
  const a = (await anchor.boundingBox())!;
  const c = (await card.boundingBox())!;
  const ed = (await page.locator(sel.editor).boundingBox())!;
  expect(c.y).toBeGreaterThan(a.y);
  expect(c.x).toBeGreaterThanOrEqual(ed.x - 1);
  expect(c.x + c.width).toBeLessThanOrEqual(ed.x + ed.width + 1);
  const vw = page.viewportSize()!.width;
  expect(c.x + c.width).toBeLessThanOrEqual(vw);

  // Tapping the underline activates its card.
  await anchor.tap();
  await expect(page.locator(sel.activeAnchor)).toHaveCount(1);
});
