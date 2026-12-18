// OWNER: S13 diagrams. "Sketch it" on a selection draws a stepped diagram (mock provider
// returns DIAGRAM_EXAMPLE_SVG); back / next change the caption; the larger view opens and closes.
import { test, expect, sel } from './fixtures/test';
import type { Page } from '@playwright/test';

const SENTENCE = 'Every claim in this essay rests on one survey of forty students.';

async function sketchSelection(page: Page) {
  const para = page.locator(sel.editor).locator('p', { hasText: 'forty students' });
  await para.click({ clickCount: 3 });
  const toolbar = page.locator(sel.selectionToolbar);
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: /sketch it/i }).click();
  const diagram = page.locator(sel.thread).locator(sel.diagram).first();
  await expect(diagram).toBeVisible({ timeout: 10_000 });
  return diagram;
}

test.describe('diagrams', () => {
  test('Sketch it renders a diagram whose back and next buttons change the caption', async ({
    page,
    signIn,
    createNote,
    openNote,
  }) => {
    await signIn();
    const id = await createNote({ title: 'Survey', markdown: SENTENCE });
    await openNote(id);
    const diagram = await sketchSelection(page);

    // Accessible drawing with a title, inside role=img; nothing executable got in.
    const img = diagram.getByRole('img');
    await expect(img).toHaveAttribute('aria-label', /claim/i);
    await expect(diagram.locator('script, foreignObject, a, image')).toHaveCount(0);

    // Autoplay walks the steps, then rests with everything shown.
    await expect(diagram).toHaveAttribute('data-mode', 'all', { timeout: 6_000 });
    const caption = diagram.getByTestId('diagram-caption');
    const resting = (await caption.textContent()) ?? '';

    await diagram.getByTestId('diagram-prev').click();
    await expect(caption).not.toHaveText(resting);
    const stepTwo = (await caption.textContent()) ?? '';
    expect(stepTwo.length).toBeGreaterThan(0);

    await diagram.getByTestId('diagram-prev').click();
    await expect(caption).not.toHaveText(stepTwo);
    const stepOne = (await caption.textContent()) ?? '';
    await expect(diagram.getByTestId('diagram-prev')).toBeDisabled();

    await diagram.getByTestId('diagram-next').click();
    await expect(caption).toHaveText(stepTwo);
    await diagram.getByTestId('diagram-next').click();
    await expect(caption).not.toHaveText(stepTwo);
    await expect(caption).not.toHaveText(stepOne);

    // Later steps are hidden while stepping, earlier ones dimmed.
    await diagram.getByTestId('diagram-prev').click();
    await expect(diagram.locator('[data-step][data-dg="hidden"]')).toHaveCount(1);
    await expect(diagram.locator('[data-step][data-dg="past"]')).toHaveCount(1);

    // Replay starts again from the first step.
    await diagram.getByTestId('diagram-replay').click();
    await expect(caption).toHaveText(stepOne);
  });

  test('See it larger opens a full view that Escape closes', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Survey', markdown: SENTENCE });
    await openNote(id);
    const diagram = await sketchSelection(page);

    const larger = diagram.getByTestId('diagram-larger');
    await larger.click();
    const full = page.getByTestId('diagram-full');
    await expect(full).toBeVisible();
    await expect(full).toHaveAttribute('role', 'dialog');
    // The drawing, not the first svg in the panel (that is the close button's icon).
    const box = await full.locator('.dgm-svg svg').boundingBox();
    const small = await diagram.locator('.dgm-svg svg').boundingBox();
    expect(box && small && box.width > small.width).toBeTruthy();

    await page.keyboard.press('Escape');
    await expect(full).toHaveCount(0);
    await expect(larger).toBeFocused();
    // The note is still there and editable afterwards.
    await expect(page.locator(sel.editor)).toContainText('forty students');
  });

  test('with reduced motion the diagram shows whole, without autoplay', async ({ page, signIn, createNote, openNote }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn();
    const id = await createNote({ title: 'Survey', markdown: SENTENCE });
    await openNote(id);
    const diagram = await sketchSelection(page);
    await expect(diagram).toHaveAttribute('data-mode', 'all');
    await expect(diagram.locator('[data-step][data-dg="hidden"]')).toHaveCount(0);
  });
});
