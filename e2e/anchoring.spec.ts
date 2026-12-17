// OWNER: S07 anchoring-margin. Desktop: quote anchoring, the margin card beside its sentence,
// detach on rewrite and return on undo, activation (wash + connector), placement 'right',
// and keyboard reach into the margin.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

const FACT = MOCK_FACTS[0].example;
const FACT2 = MOCK_FACTS[1].example;

async function setPlacement(page: Page, placement: 'both' | 'right' | 'marks') {
  const r = await page.request.patch('/api/settings', { data: { prefs: { placement } } });
  expect(r.ok()).toBeTruthy();
}

/** Select `word` inside the first anchored quote (as a person double-clicking it would). */
async function selectWordInAnchor(page: Page, word: string) {
  await page.evaluate((w) => {
    const anchor = document.querySelector('.ProseMirror .anchor');
    if (!anchor) throw new Error('no anchor');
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
  }, word);
}

test.describe('anchoring and the margin', () => {
  test('a planted fact gets a dotted underline and a card at the same height', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await setPlacement(page, 'right');
    const id = await createNote({ title: 'Anchors' });
    await openNote(id);
    await typeAtEnd(page, `A quiet opening line for the page. ${FACT}`);

    const anchor = page.locator(sel.anchor).first();
    await expect(anchor).toBeVisible({ timeout: 10_000 });
    await expect(anchor).toHaveText(FACT);
    const style = await anchor.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { line: cs.textDecorationLine, kind: cs.textDecorationStyle };
    });
    expect(style.line).toContain('underline');
    expect(style.kind).toBe('dotted');

    const card = page.locator(sel.thread).first();
    await expect(card).toBeVisible();
    const a = (await anchor.boundingBox())!;
    const c = (await card.boundingBox())!;
    expect(Math.abs(a.y - c.y)).toBeLessThanOrEqual(40);
  });

  test('rewriting the sentence removes the underline and the card; undo brings them back', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await setPlacement(page, 'right');
    const id = await createNote({ title: 'Detach' });
    await openNote(id);
    await typeAtEnd(page, FACT);
    await expect(page.locator(sel.anchor)).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator(sel.thread)).toHaveCount(1);

    await page.waitForTimeout(800); // let the typing settle into its own undo step
    await selectWordInAnchor(page, 'Moon');
    await page.keyboard.type('Mars');
    await expect(page.locator(sel.anchor)).toHaveCount(0);
    await expect(page.locator(sel.thread)).toHaveCount(0);
    await expect(page.getByTestId('margin-lost-toggle')).toHaveText('1 note lost its sentence');

    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator(sel.editor)).toContainText('visible from the Moon');
    await expect(page.locator(sel.anchor)).toHaveCount(1);
    await expect(page.locator(sel.thread)).toHaveCount(1);
    await expect(page.getByTestId('margin-lost-toggle')).toHaveCount(0);
  });

  test('clicking the underline activates its card with a wash and a connector', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await setPlacement(page, 'right');
    const id = await createNote({ title: 'Activate' });
    await openNote(id);
    await typeAtEnd(page, FACT);
    const anchor = page.locator(sel.anchor).first();
    await expect(anchor).toBeVisible({ timeout: 10_000 });

    await page.locator(sel.editor).click({ position: { x: 2, y: 2 } });
    await anchor.click();
    await expect(page.locator(sel.activeAnchor)).toHaveCount(1);
    const bg = await page.locator(sel.activeAnchor).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
    await expect(page.locator('.margin-slot.is-active')).toHaveCount(1);
    await expect(page.getByTestId('margin-connector')).toBeVisible();
  });

  test('placement "right" puts every card on the right of the column', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await setPlacement(page, 'right');
    const id = await createNote({ title: 'Right only' });
    await openNote(id);
    await typeAtEnd(page, `${FACT} ${FACT2}`);
    await expect(page.locator(sel.thread)).toHaveCount(2, { timeout: 10_000 });

    const editorBox = (await page.locator(sel.editor).boundingBox())!;
    const slots = page.locator('.margin-slot');
    await expect(slots).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      await expect(slots.nth(i)).toHaveAttribute('data-side', 'right');
      const b = (await slots.nth(i).boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(editorBox.x + editorBox.width);
    }
    // stacked, never overlapping
    const b0 = (await slots.nth(0).boundingBox())!;
    const b1 = (await slots.nth(1).boundingBox())!;
    const [top, bottom] = b0.y <= b1.y ? [b0, b1] : [b1, b0];
    expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
  });

  test('the margin is reachable from the keyboard', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await setPlacement(page, 'right');
    const id = await createNote({ title: 'Keys' });
    await openNote(id);
    await typeAtEnd(page, FACT);
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 10_000 });

    await page.locator(sel.editor).click();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('ControlOrMeta+Alt+ArrowDown');
    await expect(page.locator(sel.activeAnchor)).toHaveCount(1);
    await expect(page.locator('.margin-slot.is-active')).toBeFocused();
  });
});
