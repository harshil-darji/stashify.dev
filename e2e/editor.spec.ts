// OWNER: S06 editor. Markdown paste keeps structure; "/" inserts blocks; the selection toolbar
// formats and asks; Mod-Enter on a selection opens a margin thread; the title persists.
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';

const FIXTURE = [
  '# Field notes',
  '',
  '## Where we went',
  '',
  '### Day one',
  '',
  'We walked **far** and *slowly*, reading [the map](https://example.com/map) and $a^2+b^2=c^2$.',
  '',
  '- rivers',
  '  - small ones',
  '- hills',
  '',
  '1. pack',
  '2. leave',
  '',
  '- [ ] write it up',
  '- [x] buy film',
  '',
  '> Slow is smooth.',
  '',
  '```js',
  'const steps = 12000;',
  '```',
  '',
  '| Day | Miles |',
  '|-----|------:|',
  '| Mon | 9 |',
  '| Tue | 12 |',
  '',
  '$$',
  '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
  '$$',
].join('\n');

async function pasteText(page: Page, text: string, html = ''): Promise<void> {
  await page.locator(sel.editor).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.evaluate(
    ({ text, html, selector }) => {
      const el = document.querySelector(selector)!;
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      if (html) dt.setData('text/html', html);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { text, html, selector: sel.editor },
  );
}

test.describe('editor', () => {
  test('pasting Markdown keeps headings, lists, tasks, quote, code, table and math', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Paste test' });
    await openNote(id);
    await pasteText(page, FIXTURE);
    const ed = page.locator(sel.editor);

    await expect(ed.locator('h1', { hasText: 'Field notes' })).toBeVisible();
    await expect(ed.locator('h2', { hasText: 'Where we went' })).toBeVisible();
    await expect(ed.locator('h3', { hasText: 'Day one' })).toBeVisible();
    await expect(ed.locator('strong', { hasText: 'far' })).toBeVisible();
    await expect(ed.locator('em', { hasText: 'slowly' })).toBeVisible();
    await expect(ed.locator('a[href="https://example.com/map"]')).toBeVisible();
    await expect(ed.locator('ul ul li', { hasText: 'small ones' })).toBeVisible();
    await expect(ed.locator('ol li')).toHaveCount(2);
    await expect(ed.locator('ul[data-type="taskList"] input[type="checkbox"]')).toHaveCount(2);
    await expect(ed.locator('ul[data-type="taskList"] input[type="checkbox"]').nth(1)).toBeChecked();
    await expect(ed.locator('blockquote', { hasText: 'Slow is smooth.' })).toBeVisible();
    await expect(ed.locator('pre[data-language="js"] code')).toContainText('const steps = 12000;');
    await expect(ed.locator('table')).toBeVisible();
    await expect(ed.locator('table th')).toHaveCount(2);
    await expect(ed.locator('table td', { hasText: '12' }).first()).toBeVisible();
    await expect(ed.locator('[data-type="inline-math"] .katex')).toBeVisible();
    await expect(ed.locator('[data-type="block-math"] .katex')).toBeVisible();

    // It is saved: a reload shows the same structure.
    await expect(page.locator(sel.saveStatus)).not.toContainText(/saving/i, { timeout: 10_000 });
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator(sel.editor).locator('table')).toBeVisible();
    await expect(page.locator(sel.editor).locator('h1', { hasText: 'Field notes' })).toBeVisible();

    // The server's text includes the pasted words.
    const res = await page.request.get(`/api/notes/${id}/text`);
    expect(res.ok()).toBeTruthy();
    expect(JSON.stringify(await res.json())).toContain('Slow is smooth.');
  });

  test('typing /table and Enter inserts a table; the menu filters and closes on Escape', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Slash' });
    await openNote(id);
    await typeAtEnd(page, '/');
    const menu = page.locator('[data-testid="slash-menu"]');
    await expect(menu).toBeVisible();
    await page.keyboard.type('tab');
    await expect(menu.getByRole('option').first()).toContainText('Table');
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect(page.locator(sel.editor).locator('table')).toBeVisible();
    await expect(page.locator(sel.editor)).not.toContainText('/tab');

    // Escape keeps the typed text.
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/quo');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(page.locator(sel.editor)).toContainText('/quo');
  });

  test('the selection toolbar formats text and Mod-Enter opens a thread', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Toolbar', markdown: 'Bridges carry loads across rivers and valleys.' });
    await openNote(id);
    const para = page.locator(sel.editor).locator('p', { hasText: 'Bridges carry' });
    await para.click({ clickCount: 3 });
    const toolbar = page.locator(sel.selectionToolbar);
    await expect(toolbar).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /look at this/i })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /sketch it/i })).toBeVisible();

    await toolbar.getByRole('button', { name: 'Italic' }).click();
    await expect(page.locator(sel.editor).locator('em', { hasText: 'Bridges carry' })).toBeVisible();

    await para.click({ clickCount: 3 });
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator(sel.thread).first()).toBeVisible({ timeout: 10_000 });
  });

  test('the title persists and Enter moves into the body', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: '' });
    await openNote(id);
    const title = page.locator(sel.title);
    await expect(title).toHaveAttribute('placeholder', 'Untitled');
    await title.click();
    await title.fill('A walk in the hills');
    await page.keyboard.press('Enter');
    await page.keyboard.type('First line of the body.');
    await expect(page.locator(sel.editor)).toContainText('First line of the body.');
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.locator(sel.title)).toHaveValue('A walk in the hills');
    await expect(page.locator(sel.editor)).toContainText('First line of the body.');
  });
});
