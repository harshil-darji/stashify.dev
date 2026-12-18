// Links open from the note: Cmd/Ctrl-click, or the link popover a plain click or a resting
// pointer brings up. Nothing here reaches the network: every request that isn't for the app
// itself is answered with a tiny stub page.
import type { BrowserContext, Locator } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';

// Belt and braces: the browser's own speculative connections (a hovered link is preconnected)
// go to a dead local proxy, so not even those leave the machine. The app itself is on loopback,
// which Chrome never sends through a proxy.
test.use({
  launchOptions: {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ['--proxy-server=http://127.0.0.1:9'],
  },
});

const STUB = '<!doctype html><meta charset="utf-8"><title>Stub page</title><p>Stub page</p>';

/** Answer every request that isn't for the app with a stub page, so opened links stay offline. */
async function stubExternal(context: BrowserContext): Promise<void> {
  const app = new URL(process.env.E2E_BASE_URL!).host;
  await context.route(
    (url) => url.host !== app,
    (route) => route.fulfill({ status: 200, contentType: 'text/html', body: STUB }),
  );
}

/** Run `act` and expect it to open `url` in a new page (tab). */
async function expectOpens(context: BrowserContext, act: () => Promise<unknown>, url: string): Promise<void> {
  const opened = context.waitForEvent('page', { timeout: 8_000 });
  await act();
  const page = await opened;
  await expect.poll(() => page.url()).toBe(url);
  await page.close();
}

/** Count pages opened while `act` runs (and for a moment after). */
async function pagesOpenedBy(context: BrowserContext, act: () => Promise<unknown>, settleMs = 800): Promise<number> {
  let n = 0;
  const on = () => { n += 1; };
  context.on('page', on);
  try {
    await act();
    await new Promise((r) => setTimeout(r, settleMs));
  } finally {
    context.off('page', on);
  }
  return n;
}

function expectSafeTarget(link: Locator): Promise<void> {
  return (async () => {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(link).toHaveAttribute('rel', /noreferrer/);
  })();
}

const NOTE_LINK = 'https://example.com/tide-tables';
const NOTE_MD = `Check [the tide tables](${NOTE_LINK}) before the walk.\n\nPack a flask.`;

test.describe('links in the note', () => {
  test.beforeEach(async ({ context }) => { await stubExternal(context); });

  test('Cmd/Ctrl-click opens a link in a new tab', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Walk', markdown: NOTE_MD }));
    const link = page.locator(`${sel.editor} a`, { hasText: 'the tide tables' });
    await expect(link).toHaveAttribute('href', NOTE_LINK);
    await expectSafeTarget(link);
    await expectOpens(context, () => link.click({ modifiers: ['ControlOrMeta'] }), NOTE_LINK);
  });

  test('a plain click places the caret; the popover shows the URL and opens it', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Walk', markdown: NOTE_MD }));
    const link = page.locator(`${sel.editor} a`, { hasText: 'the tide tables' });
    const opened = await pagesOpenedBy(context, () => link.click());
    expect(opened).toBe(0);
    // The caret is in the link, so typing edits it.
    const popover = page.getByTestId('link-popover');
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId('link-popover-url')).toHaveText(NOTE_LINK);
    await expectOpens(context, () => popover.getByTestId('link-open').click(), NOTE_LINK);
  });

  test('resting the pointer on a link shows its popover; Copy copies the address', async ({ page, context, signIn, createNote, openNote }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await signIn();
    await openNote(await createNote({ title: 'Walk', markdown: NOTE_MD }));
    await page.locator(sel.editor).getByText('Pack a flask.').click();
    const popover = page.getByTestId('link-popover');
    await expect(popover).toHaveCount(0);
    await page.locator(`${sel.editor} a`, { hasText: 'the tide tables' }).hover();
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId('link-popover-url')).toHaveAttribute('href', NOTE_LINK);
    await expectSafeTarget(popover.getByTestId('link-popover-url'));
    await popover.getByTestId('link-copy').click();
    await expect(popover.getByTestId('link-copy')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(NOTE_LINK);
    // Moving away hides it again.
    await page.locator(sel.title).hover();
    await expect(popover).toHaveCount(0);
  });

  test('the popover edits and removes a link', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Walk', markdown: NOTE_MD }));
    const link = page.locator(`${sel.editor} a`, { hasText: 'the tide tables' });
    await link.click();
    const popover = page.getByTestId('link-popover');
    await popover.getByTestId('link-edit').click();
    const input = popover.getByTestId('link-popover-input');
    await expect(input).toHaveValue(NOTE_LINK);
    await input.fill('example.org/charts');
    await input.press('Enter');
    await expect(page.locator(`${sel.editor} a`, { hasText: 'the tide tables' })).toHaveAttribute('href', 'https://example.org/charts');
    // A script URL is refused and the link keeps its address.
    await page.locator(`${sel.editor} a`, { hasText: 'the tide tables' }).click();
    await popover.getByTestId('link-edit').click();
    await input.fill('javascript:alert(1)');
    await input.press('Enter');
    await expect(popover.getByTestId('link-popover-error')).toBeVisible();
    await input.press('Escape');
    await expect(page.locator(`${sel.editor} a`, { hasText: 'the tide tables' })).toHaveAttribute('href', 'https://example.org/charts');
    await page.locator(`${sel.editor} a`, { hasText: 'the tide tables' }).click();
    await popover.getByTestId('link-remove').click();
    await expect(page.locator(`${sel.editor} a`)).toHaveCount(0);
    await expect(page.locator(sel.editor)).toContainText('Check the tide tables before the walk.');
  });

  test('typed URLs and Markdown links become links; script links never do', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Typed' }));
    await typeAtEnd(page, 'See https://example.com/typed for more. ');
    await page.keyboard.type('Or [the map](https://example.com/map) here. ', { delay: 5 });
    await page.keyboard.type('Never [this one](javascript:alert(1)) though.', { delay: 5 });
    await expect(page.locator(`${sel.editor} a[href="https://example.com/typed"]`)).toHaveText('https://example.com/typed');
    await expect(page.locator(`${sel.editor} a[href="https://example.com/map"]`)).toHaveText('the map');
    await expect(page.locator(`${sel.editor} a`)).toHaveCount(2);
    await expect(page.locator(`${sel.editor} a[href^="javascript"]`)).toHaveCount(0);
    const words = page.locator(sel.editor).getByText('[this one](javascript:alert(1))');
    await expect(words).toBeVisible();
    expect(await pagesOpenedBy(context, () => words.click({ modifiers: ['ControlOrMeta'] }))).toBe(0);
  });

  test('a note saved with a script link shows it as plain words', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Bad', markdown: 'Do not [press me](javascript:alert(1)) at all.' }));
    await expect(page.locator(sel.editor)).toContainText('press me');
    await expect(page.locator(`${sel.editor} a[href^="javascript"]`)).toHaveCount(0);
    const words = page.locator(sel.editor).getByText('press me');
    expect(await pagesOpenedBy(context, () => words.click({ modifiers: ['ControlOrMeta'] }))).toBe(0);
  });
});
