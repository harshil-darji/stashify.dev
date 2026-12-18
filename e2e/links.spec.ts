// Links open everywhere they show: in the note (Cmd/Ctrl-click or the link popover), in margin
// notes, in chat answers, in web sources and on shared pages. Nothing here reaches the network: every request that
// isn't for the app itself is answered with a tiny stub page. The mock AI ends its text with a
// Markdown link when the writer's words carry its test-only "[[mock-link:<url>]]" phrase
// (server/ai/provider/mock.ts).
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { ROUTES, type NoteTextResponse } from '../shared/api';

// Belt and braces: the browser's own speculative connections (a hovered link is preconnected)
// go to a dead local proxy, so not even those leave the machine. The app itself is on loopback,
// which Chrome never sends through a proxy.
test.use({
  launchOptions: {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ['--proxy-server=http://127.0.0.1:9'],
  },
});

const FACT = MOCK_FACTS[0].example;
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

async function openChat(page: Page): Promise<Locator> {
  const panel = page.locator(sel.chatPanel);
  if (!(await panel.isVisible().catch(() => false))) await page.locator(sel.chatButton).click();
  await expect(panel).toBeVisible();
  return panel;
}

async function ask(page: Page, text: string): Promise<Locator> {
  const before = await page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`).count();
  await page.locator(sel.chatInput).fill(text);
  await page.locator(sel.chatInput).press('Enter');
  const answers = page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`);
  await expect(answers).toHaveCount(before + 1, { timeout: 15_000 });
  const answer = answers.last();
  await expect(page.locator(`${sel.chatPanel} [data-streaming="true"]`)).toHaveCount(0, { timeout: 15_000 });
  return answer;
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

test.describe('links from the model', () => {
  test.beforeEach(async ({ context }) => { await stubExternal(context); });

  test('a link in a margin note opens, collapsed or open', async ({ page, context, signIn, createNote, openNote }) => {
    const url = 'https://example.com/great-wall';
    await signIn();
    await openNote(await createNote({ title: 'Wall' }));
    await typeAtEnd(page, `${FACT} [[mock-link:${url}]]`);
    const card = page.locator(sel.thread).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    const link = card.getByRole('link', { name: 'the reference' });
    await expect(link).toHaveAttribute('href', url);
    await expectSafeTarget(link);
    // Collapsed: the press on a card opens it, but a press on a link only follows the link.
    await expect(card).not.toHaveAttribute('aria-current', 'true');
    await expectOpens(context, () => link.click(), url);
    await expect(card).not.toHaveAttribute('aria-current', 'true');
    // And once the card is open.
    await card.locator(sel.aiText).first().click({ position: { x: 4, y: 4 } });
    await expect(card).toHaveAttribute('aria-current', 'true');
    await expectOpens(context, () => card.getByRole('link', { name: 'the reference' }).click(), url);
  });

  test('links in a thread reply, the model\'s and the writer\'s, open', async ({ page, context, signIn, createNote, openNote }) => {
    const url = 'https://example.com/reply-reading';
    await signIn();
    await openNote(await createNote({ title: 'Wall' }));
    await typeAtEnd(page, FACT);
    const card = page.locator(sel.thread).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await card.locator(sel.aiText).first().click();
    const box = page.locator(sel.threadReply);
    await box.fill(`Is https://example.com/mine right? [[mock-link:${url}]]`);
    await box.press('Enter');
    await expect(card.locator(sel.aiText)).toHaveCount(2, { timeout: 15_000 });
    const link = card.locator(sel.aiText).nth(1).getByRole('link', { name: 'the reference' });
    await expect(link).toHaveAttribute('href', url);
    await expectOpens(context, () => link.click(), url);
    // The URL in the writer's own reply opens too.
    const mine = card.locator('.thread-user-text').getByRole('link', { name: 'https://example.com/mine' });
    await expectSafeTarget(mine);
    await expectOpens(context, () => mine.click(), 'https://example.com/mine');
  });

  test('links in chat answers and questions open; a script link is plain words', async ({ page, context, signIn, createNote, openNote }) => {
    const url = 'https://example.com/chat-reading';
    await signIn();
    await openNote(await createNote({ title: 'Tides', markdown: 'Tides follow the Moon, mostly.' }));
    await openChat(page);
    const answer = await ask(page, `Where can I read more? [[mock-link:${url}]]`);
    const link = answer.getByRole('link', { name: 'the reference' });
    await expect(link).toHaveAttribute('href', url);
    await expectSafeTarget(link);
    await expectOpens(context, () => link.click(), url);

    // A URL the writer typed in their own question is a link too.
    await ask(page, 'Is https://example.com/asked any good?');
    const mine = page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="user"]`).last().getByRole('link', { name: 'https://example.com/asked' });
    await expectSafeTarget(mine);
    await expectOpens(context, () => mine.click(), 'https://example.com/asked');

    const bad = await ask(page, 'And this one? [[mock-link:javascript:alert(1)]]');
    await expect(bad).toContainText('See the reference.');
    await expect(bad.locator(`${sel.aiText} a`)).toHaveCount(0);
    expect(await pagesOpenedBy(context, () => bad.getByText('See the reference.').click())).toBe(0);
  });

  test('web sources and citation chips open', async ({ page, context, signIn, createNote, openNote }) => {
    await signIn();
    await openNote(await createNote({ title: 'Lighthouses', markdown: 'Notes for the coast trip.' }));
    await openChat(page);
    const web = page.getByTestId('chat-web');
    await expect(web).toBeEnabled();
    await web.check();
    const answer = await ask(page, 'Tallest lighthouse');
    const source = answer.locator('[data-testid="thread-sources"] a').first();
    await expect(source).toHaveAttribute('href', 'https://example.org/search/tallest-lighthouse');
    await expectSafeTarget(source);
    await expectOpens(context, () => source.click(), 'https://example.org/search/tallest-lighthouse');
    const cite = answer.locator('a[data-cite="1"]');
    await expect(cite).toBeVisible();
    await expectOpens(context, () => cite.click(), 'https://example.org/search/tallest-lighthouse');
  });
});

test.describe('links on a shared page', () => {
  test('links in the note and in its margin notes open for a reader', async ({ page, browser, signIn, createNote, openNote }) => {
    const noteUrl = 'https://example.com/shared-note-link';
    const marginUrl = 'https://example.com/shared-margin-link';
    await signIn();
    const noteId = await createNote({
      title: 'Seen from the Moon',
      markdown: `${FACT} [[mock-link:${marginUrl}]]\n\nMore in [the article](${noteUrl}).`,
    });
    // Plant a margin note through the read task, the way share.spec.ts does.
    const text = (await (await page.request.get(ROUTES.noteText(noteId))).json()) as NoteTextResponse;
    const target = text.blocks.find((b) => b.text.includes(FACT))!;
    const ai = await page.request.post(ROUTES.ai, {
      data: { task: 'read', noteId, requestId: 'e2e-links', title: text.title, noteText: text.text, targets: [{ blockId: target.blockId, text: target.text }] },
    });
    expect(ai.ok()).toBeTruthy();

    await openNote(noteId);
    await page.locator(sel.shareButton).click();
    const dialog = page.getByTestId('share-dialog');
    await dialog.getByTestId('share-with-thoughts').check();
    await dialog.getByTestId('share-create').click();
    const path = new URL(await dialog.getByTestId('share-url').inputValue()).pathname;

    const stranger = await browser.newContext();
    try {
      await stubExternal(stranger);
      const reader = await stranger.newPage();
      await reader.goto(path);
      const noteLink = reader.getByRole('link', { name: 'the article' });
      await expect(noteLink).toHaveAttribute('href', noteUrl);
      await expectSafeTarget(noteLink);
      await expectOpens(stranger, () => noteLink.click(), noteUrl);
      const marginLink = reader.getByTestId('share-note').first().getByRole('link', { name: 'the reference' });
      await expect(marginLink).toHaveAttribute('href', marginUrl);
      await expectOpens(stranger, () => marginLink.click(), marginUrl);
    } finally {
      await stranger.close();
    }
  });
});

test.describe('links in settings', () => {
  test('an app tile\'s "About this app" opens its docs in a new tab', async ({ page, context, signIn }) => {
    await stubExternal(context);
    await signIn();
    await page.goto('/settings/apps');
    const docs = page.getByTestId('app-docs').first();
    await expect(docs).toBeVisible();
    const href = (await docs.getAttribute('href'))!;
    expect(href).toMatch(/^https:\/\//);
    await expectSafeTarget(docs);
    await expectOpens(context, () => docs.click(), href);
  });
});
