// On a phone there is no Cmd/Ctrl-click: a tap on a link in the note puts the caret there and
// shows the link popover, whose Open button opens the link. Nothing reaches the network: every
// request that isn't for the app is answered with a stub page.
import { test, expect, sel } from './fixtures/test';

test.use({
  launchOptions: {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ['--proxy-server=http://127.0.0.1:9'],
  },
});

const STUB = '<!doctype html><meta charset="utf-8"><title>Stub page</title><p>Stub page</p>';
const NOTE_LINK = 'https://example.com/tide-tables';
const NOTE_MD = `Check [the tide tables](${NOTE_LINK}) before the walk.\n\nPack a flask.`;

test('a tap on a link in the note shows the popover, and Open opens it', async ({ page, context, signIn, createNote, openNote }) => {
  const app = new URL(process.env.E2E_BASE_URL!).host;
  await context.route(
    (url) => url.host !== app,
    (route) => route.fulfill({ status: 200, contentType: 'text/html', body: STUB }),
  );
  await signIn();
  await openNote(await createNote({ title: 'Walk', markdown: NOTE_MD }));
  const link = page.locator(`${sel.editor} a`, { hasText: 'the tide tables' });
  await link.tap();
  const popover = page.getByTestId('link-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId('link-popover-url')).toHaveText(NOTE_LINK);
  const open = popover.getByTestId('link-open');
  const box = await open.boundingBox();
  expect(box && box.height).toBeGreaterThanOrEqual(44);
  const opened = context.waitForEvent('page', { timeout: 8_000 });
  await open.tap();
  const tab = await opened;
  await expect.poll(() => tab.url()).toBe(NOTE_LINK);
});
