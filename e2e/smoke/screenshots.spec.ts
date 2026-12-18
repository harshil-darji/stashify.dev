// OWNER: S20 e2e-harness. Visual sanity: full-page screenshots of the key screens, saved to
// docs/screenshots/ (committed with the PR; override with SCREENSHOT_DIR). Only seeded fake
// data: example.com users with made-up names and the mock AI's planted facts.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Page } from '@playwright/test';
import { test, expect, sel, editorReady, typeAtEnd } from '../fixtures/test';
import { test as appTest, FAKE_APP_ID } from '../fixtures/fakeApp';
import { freePort, startAppServer } from '../fixtures/server';
import { cliToolsEnv } from '../fixtures/cliTools';
import { answerNamePrompt, openThread, anchorFor, askChat, replyInThread, threadWith } from '../fixtures/ui';
import { MOCK_FACTS } from '../../shared/ai';
import { PAGES, ROUTES } from '../../shared/api';
import { AUTH_ROUTES, type DevicesResponse } from '../../shared/auth';

const DIR = process.env.SCREENSHOT_DIR ?? join(process.cwd(), 'docs', 'screenshots');
const BOILING = MOCK_FACTS.find((f) => f.id === 'boiling')!;
const WALL = MOCK_FACTS[0];

const SAMPLE_NOTE = [
  '## Why bread rises',
  '',
  'Yeast eats the sugars in flour and gives off carbon dioxide. The gluten network traps the gas, so the dough puffs up.',
  '',
  '- Warm water speeds the yeast up',
  '- Salt slows it down',
  '- Time builds flavour',
].join('\n');

async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  // Let fonts and the ink-in settle.
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: join(DIR, `${name}.png`), fullPage: opts.fullPage ?? true, animations: 'disabled' });
}

/** One element on its own. */
async function shotOf(page: Page, selector: string, name: string): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.locator(selector).screenshot({ path: join(DIR, `${name}.png`), animations: 'disabled' });
}

/**
 * The settings dialog stops at 680px and scrolls inside. For a picture of a whole section, give
 * the window room and let the dialog use it, then scroll the section back to its top.
 */
async function roomySettings(page: Page, height = 1080): Promise<void> {
  await page.setViewportSize({ width: 1280, height });
  await page.addStyleTag({ content: '.set-dialog { height: calc(100vh - 48px) !important; }' });
}
async function settingsToTop(page: Page): Promise<void> {
  await page.locator('.set-body').evaluate((el) => { el.scrollTop = 0; });
}

test.describe('screenshots', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  });

  test('sign-in page', async ({ page }) => {
    await page.goto(PAGES.signin);
    await expect(page.getByRole('textbox').first()).toBeVisible();
    await shot(page, 'signin');
  });

  test('first run: name prompt and welcome note', async ({ page, signIn }) => {
    await signIn({ email: 'ada.writer@example.com', name: 'Ada Writer', keepOnboarding: true });
    await page.goto(PAGES.home);
    await page.waitForURL(/\/n\//);
    await editorReady(page);
    const prompt = page.locator('[data-testid="name-prompt"]');
    if (await prompt.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) {
      await shot(page, 'first-run-name-prompt');
    }
    await answerNamePrompt(page, { waitMs: 2_000 });
    await openThread(threadWith(page, WALL.question.slice(0, 40)));
    await expect(threadWith(page, WALL.question.slice(0, 40)).locator(sel.diagram)).toBeVisible();
    await shot(page, 'welcome-note');
  });

  test('desktop note with margin question, reply and side chat', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    const id = await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(`I timed the kettle this morning. ${BOILING.example}`, { delay: 2 });
    const thread = threadWith(page, BOILING.question.slice(0, 40));
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(anchorFor(page, BOILING.example).first()).toBeVisible();
    await page.locator(sel.title).click(); // move the caret out of the body
    await shot(page, 'note-margin');

    await replyInThread(thread, 'I read 50 off a cooking thermometer.');
    await expect(thread.locator(sel.aiText)).toHaveCount(2, { timeout: 10_000 });
    await shot(page, 'note-thread-reply');

    const answer = await askChat(page, 'Can you find the error in this note?');
    // Wait for the whole answer, not the "Thinking…" placeholder.
    await expect(page.locator(sel.chatPanel).getByRole('button', { name: /^stop/i })).toBeHidden({ timeout: 15_000 });
    await expect(answer).not.toHaveText(/^\s*Thinking/i);
    await shot(page, 'side-chat');
  });

  test('hero: a note with one margin question', async ({ browser, baseURL }) => {
    // Sharp at 2x for the README hero (docs/brand/hero.png is composed from this).
    const ctx = await browser.newContext({ baseURL, viewport: { width: 1180, height: 700 }, deviceScaleFactor: 2, reducedMotion: 'reduce', colorScheme: 'light' });
    try {
      const page = await ctx.newPage();
      const login = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'sam.rivera@example.com', name: 'Sam Rivera' } });
      expect(login.ok()).toBeTruthy();
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      const markdown = [
        'From the space station, about 400 km up, cities glow at night and rivers catch the sun. Roads and airports show up in good light.',
        '',
        '- Night side: city lights, fishing fleets, lightning',
        '- Day side: rivers, deserts, big reservoirs',
      ].join('\n');
      const created = await page.request.post(ROUTES.notes, { data: { title: 'What astronauts actually see', markdown } });
      const id = ((await created.json()) as { note: { id: string } }).note.id;
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await typeAtEnd(page, '');
      await page.keyboard.press('Enter');
      await page.keyboard.type(`Everyone repeats one claim. ${WALL.example}`, { delay: 2 });
      await expect(threadWith(page, WALL.question.slice(0, 30))).toBeVisible({ timeout: 10_000 });
      await page.locator(sel.title).click();
      await shot(page, 'hero-app', { fullPage: false });
    } finally {
      await ctx.close();
    }
  });

  test('co-writer mode drafts on request', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    const id = await createNote({
      title: 'Sourdough, week one',
      markdown: 'My first loaf came out flat. I think the starter was not ready yet.\n\n- Feed it twice a day\n- Wait for it to double',
    });
    await openNote(id);
    await page.locator('[data-testid="cowriter-toggle"]').click();
    await expect(page.locator('[data-testid="cowriter-chip"]')).toBeVisible();
    const answer = await askChat(page, 'Write an intro paragraph for this blog post.');
    await expect(page.locator(sel.chatPanel).getByRole('button', { name: /^stop/i })).toBeHidden({ timeout: 15_000 });
    await expect(answer).toContainText("Here's a draft you can paste in:");
    await page.locator(sel.title).click();
    await shot(page, 'cowriter');
  });

  test('margin menu: clear a noisy margin', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    const id = await createNote({ title: 'Study notes: things I keep getting wrong' });
    await openNote(id);
    for (const fact of MOCK_FACTS.slice(0, 3)) {
      const before = await page.locator(sel.thread).count();
      await typeAtEnd(page, fact.example);
      await page.keyboard.press('Enter');
      await expect(page.locator(sel.thread)).toHaveCount(before + 1, { timeout: 15_000 });
    }
    await page.locator(sel.title).click();
    await page.getByTestId('margin-menu').click();
    await expect(page.getByTestId('margin-go-quiet')).toBeVisible();
    await shot(page, 'margin-menu', { fullPage: false });
  });

  test('margin bar: lost and resolved notes stay in view', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    await api.patchSettings({ prefs: { placement: 'right' } });
    const filler = [
      'Spaced repetition works because each review lands just before the memory fades.',
      'Writing the idea in my own words is slower, but it is the version I still remember a week later.',
      'When a chapter feels easy, I quiz myself before moving on, because easy often means I only recognise it.',
      'Mixing topics in one session feels worse in the moment and works better on the test.',
    ];
    const markdown = Array.from({ length: 6 }, () => filler.join('\n\n')).join('\n\n');
    const id = await createNote({ title: 'Study notes: things I keep getting wrong', markdown });
    await openNote(id);
    for (const fact of [MOCK_FACTS[0], MOCK_FACTS[1]]) {
      const before = await page.locator(sel.thread).count();
      await typeAtEnd(page, '');
      await page.keyboard.press('Enter');
      await page.keyboard.type(fact.example, { delay: 2 });
      await expect(page.locator(sel.thread)).toHaveCount(before + 1, { timeout: 15_000 });
    }
    await page.getByTestId('margin-menu').click();
    await page.getByTestId('margin-resolve-all').click();
    await expect(page.getByTestId('margin-resolved-toggle')).toBeVisible();
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(BOILING.example, { delay: 2 });
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const anchor = [...document.querySelectorAll('.ProseMirror .anchor')].find((a) => (a.textContent ?? '').includes('boils'))!;
      const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = (n.nodeValue ?? '').indexOf('50');
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 2);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
    });
    await page.keyboard.type('100');
    await expect(page.getByTestId('margin-lost-toggle')).toBeVisible();
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(MOCK_FACTS[3].example, { delay: 2 });
    await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByTestId('margin-bar')).toBeInViewport();
    await page.waitForTimeout(300);
    await shot(page, 'margin-bar', { fullPage: false });
  });

  test('dark mode', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn({ email: 'noor.haddad@example.com', name: 'Noor Haddad' });
    await api.patchSettings({ prefs: { theme: 'dark' } });
    const id = await createNote({ title: 'Evening pages', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(WALL.example, { delay: 2 });
    await expect(threadWith(page, WALL.question.slice(0, 40))).toBeVisible({ timeout: 10_000 });
    await page.locator(sel.title).click();
    await shot(page, 'note-dark');
  });

  test('link popover on a link in a note', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'ines.moreau@example.com', name: 'Ines Moreau' });
    const id = await createNote({
      title: 'Sourdough log',
      markdown: [
        '## Starter, week two',
        '',
        'Fed the starter at 9 and it doubled by 2. The [hydration guide](https://example.com/bread/hydration) says to drop to 70% for a tighter crumb.',
        '',
        '- Rye flour makes it livelier',
        '- A cooler shelf slows it down',
      ].join('\n'),
    });
    await openNote(id);
    // A plain click puts the caret in the link; the card shows under it.
    await page.locator(`${sel.editor} a`, { hasText: 'hydration guide' }).click();
    const pop = page.getByTestId('link-popover');
    await expect(pop).toHaveClass(/is-placed/);
    await expect(pop.getByTestId('link-popover-url')).toHaveText('https://example.com/bread/hydration');
    await shot(page, 'link-popover', { fullPage: false });
  });

  test('error details next to a failed chat answer, light and dark', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'sam.rivera@example.com', name: 'Sam Rivera' });
    const id = await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await openNote(id);
    // The mock AI fails on its test-only "[[mock-fail:<kind>]]" phrase. Add it on the way out, so
    // the message on screen stays the one the person typed.
    await page.route('**/api/notes/*/chat', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { text?: string };
      await route.continue({ postData: JSON.stringify({ ...body, text: `${body.text ?? ''} [[mock-fail:429]]` }) });
    });
    await page.locator(sel.chatButton).click();
    const panel = page.locator(sel.chatPanel);
    await expect(panel).toBeVisible();
    await page.locator(sel.chatInput).fill('Is my rising time right for a cold kitchen?');
    await page.locator(sel.chatInput).press('Enter');
    const notice = panel.getByTestId('chat-notice');
    await expect(notice).toContainText('The model had trouble answering', { timeout: 15_000 });
    await notice.getByTestId('chat-error-details-link').click();
    const pop = page.getByTestId('chat-error-details');
    await expect(pop).toHaveAttribute('data-placed', 'true');
    await expect(pop.getByTestId('chat-error-details-status')).toHaveText('429');
    // The chat panel is fixed to the window, so a full-page picture would cut it short.
    await shot(page, 'error-details', { fullPage: false });

    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await expect(pop).toBeVisible();
    await shot(page, 'error-details-dark', { fullPage: false });
  });

  test('settings', async ({ page, signIn, api }) => {
    await signIn({ email: 'lee.park@example.com', name: 'Lee Park' });
    await api.patchSettings({ displayName: 'Lee Park' });
    await page.request.post(ROUTES.memory, { data: { text: 'I teach 9th grade biology.' } });
    await page.goto(PAGES.settings('customize'));
    await expect(page.locator('[data-testid="settings-dialog"]').or(page.getByRole('dialog')).first()).toBeVisible();
    await shot(page, 'settings');
  });

  test('library', async ({ page, signIn, createNote }) => {
    await signIn({ email: 'jo.bauer@example.com', name: 'Jo Bauer' });
    await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await createNote({ title: 'Reading list', markdown: 'Books to finish before spring.' });
    await createNote({ title: 'Trip ideas', markdown: 'A slow week on the coast, mostly walking.' });
    await page.goto(PAGES.library);
    await expect(page.getByText('Reading list').first()).toBeVisible();
    await shot(page, 'library');
  });

  test('public share page', async ({ page, browser, baseURL, signIn, createNote, openNote }) => {
    await signIn({ email: 'mira.costa@example.com', name: 'Mira Costa' });
    const id = await createNote({ title: 'Kitchen science', markdown: SAMPLE_NOTE });
    await openNote(id);
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.keyboard.type(BOILING.example, { delay: 2 });
    await expect(threadWith(page, BOILING.question.slice(0, 40))).toBeVisible({ timeout: 10_000 });
    // Let the edit reach the server before sharing.
    await expect.poll(async () => ((await (await page.request.get(ROUTES.noteText(id))).json()) as { text: string }).text, { timeout: 15_000 }).toContain(BOILING.example);
    const r = await page.request.post(ROUTES.noteShare(id), { data: { withThoughts: true } });
    expect(r.ok()).toBeTruthy();
    const { url } = (await r.json()) as { url: string };
    const anon = await browser.newContext({ baseURL, reducedMotion: 'reduce' });
    try {
      const pub = await anon.newPage();
      await pub.goto(url);
      await expect(pub.getByText(BOILING.example).first()).toBeVisible();
      await shot(pub, 'share-public');
    } finally {
      await anon.close();
    }
  });

  test('phone: inline cards under the sentence', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL, reducedMotion: 'reduce' });
    try {
      const page = await ctx.newPage();
      const login = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'kai.moreno@example.com', name: 'Kai Moreno' } });
      expect(login.ok()).toBeTruthy();
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      const created = await page.request.post(ROUTES.notes, { data: { title: 'Pocket notes', markdown: SAMPLE_NOTE } });
      const id = ((await created.json()) as { note: { id: string } }).note.id;
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await typeAtEnd(page, '');
      await page.keyboard.press('Enter');
      await page.keyboard.type(BOILING.example, { delay: 2 });
      await expect(page.locator(sel.thread).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 });
      await page.locator(sel.title).click();
      await shot(page, 'phone-inline-cards');
    } finally {
      await ctx.close();
    }
  });

  test('every size: phone, tablet and desktop with resized panes', async ({ browser, baseURL }) => {
    const sizes = [
      { name: 'layout-phone', device: devices['Pixel 7'] },
      { name: 'layout-tablet', device: { ...devices['iPad (gen 7) landscape'], hasTouch: false, isMobile: false } },
      { name: 'layout-desktop', device: { viewport: { width: 1600, height: 940 } } },
    ];
    for (const sz of sizes) {
      const ctx = await browser.newContext({ ...sz.device, baseURL, reducedMotion: 'reduce' });
      try {
        const page = await ctx.newPage();
        const login = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'ana.ruiz@example.com', name: 'Ana Ruiz' } });
        expect(login.ok()).toBeTruthy();
        await page.request.patch(ROUTES.settings, { data: { onboarded: true, prefs: { placement: 'right' } } });
        const created = await page.request.post(ROUTES.notes, { data: { title: 'Kitchen science', markdown: SAMPLE_NOTE } });
        const id = ((await created.json()) as { note: { id: string } }).note.id;
        await page.goto(PAGES.note(id));
        await editorReady(page);
        await typeAtEnd(page, '');
        await page.keyboard.press('Enter');
        await page.keyboard.type(BOILING.example, { delay: 2 });
        await expect(page.locator(sel.thread).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 });
        if (sz.name === 'layout-desktop') {
          // Wider margin notes, a wider chat: the widths the person dragged to.
          await page.getByTestId('resize-margin').focus();
          for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
          await page.locator(sel.chatButton).click();
          await expect(page.locator(sel.chatPanel)).toBeVisible();
          await page.getByTestId('resize-chat').focus();
          for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
          await page.locator(sel.chatInput).fill('What should I check before I trust this number?');
        }
        await page.locator(sel.title).click();
        await page.waitForTimeout(400);
        await shot(page, sz.name, { fullPage: false });
      } finally {
        await ctx.close();
      }
    }
  });
});

// Sign-in screens on a fresh server with passwords only (no dev login, no email links).
test.describe('screenshots: sign-in and devices', () => {
  test('owner setup, password sign-in, devices and access', async ({ browser }) => {
    // A made-up public address, so links shown in Settings read like a real deployment.
    const port = await freePort();
    const srv = await startAppServer({
      PORT: String(port),
      ENABLE_DEV_LOGIN: '0',
      MAGIC_LINK_ENABLED: '0',
      PUBLIC_URL: 'https://notes.example.com',
      ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    });
    const opts = { baseURL: srv.baseURL, reducedMotion: 'reduce' as const, colorScheme: 'light' as const };
    const first = await browser.newContext(opts);
    const second = await browser.newContext(opts);
    try {
      const page = await first.newPage();
      await page.goto(PAGES.signin);
      await expect(page.locator('[data-testid="owner-setup"]')).toBeVisible();
      await page.locator('[data-testid="setup-name"]').fill('Rowan Field');
      await page.locator('[data-testid="setup-email"]').fill('rowan.field@example.com');
      await page.locator('[data-testid="setup-password"]').fill('a quiet morning by the lake');
      await shot(page, 'owner-setup');
      await page.locator('[data-testid="setup-submit"]').click();
      await expect(page.locator('main.signin')).toHaveCount(0, { timeout: 15_000 });
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });

      // Password sign-in, as a second device sees it.
      const other = await second.newPage();
      await other.goto(PAGES.signin);
      await expect(other.locator('[data-testid="password-submit"]')).toBeVisible();
      await other.locator('[data-testid="magic-email"]').fill('rowan.field@example.com');
      await other.locator('[data-testid="password-input"]').fill('a quiet morning by the lake');
      await shot(other, 'signin-password');
      await other.locator('[data-testid="password-submit"]').click();
      await expect(other.locator('main.signin')).toHaveCount(0, { timeout: 15_000 });

      // Settings › Sign-in & devices: two named devices and a pairing code.
      const { devices } = (await (await page.request.get(AUTH_ROUTES.devices)).json()) as DevicesResponse;
      for (const d of devices) {
        await page.request.patch(AUTH_ROUTES.device(d.id), { data: { name: d.current ? 'Studio desktop' : 'Kitchen laptop' } });
      }
      await page.goto(PAGES.settings('devices'));
      await roomySettings(page);
      await expect(page.locator('[data-testid="device-row"]')).toHaveCount(2);
      await page.locator('[data-testid="pair-create"]').click();
      await expect(page.locator('[data-testid="pair-code-display"]')).toBeVisible();
      await settingsToTop(page);
      await shot(page, 'settings-devices');

      // Settings › People & access: invite-only, one invite waiting, no Google client yet.
      await page.goto(PAGES.settings('access'));
      await page.locator('[data-testid="invite-email"]').fill('ines.moreau@example.com');
      await page.locator('[data-testid="invite-create"]').click();
      await expect(page.locator('[data-testid="invite-row"]')).toHaveCount(1);
      await page.locator('[data-testid="invite-created-done"]').click();
      await expect(page.locator('[data-testid="google-client-id"]')).toHaveValue('');
      await roomySettings(page, 1180);
      await settingsToTop(page);
      await shot(page, 'settings-access');
    } finally {
      await first.close();
      await second.close();
      await srv.stop();
    }
  });
});

// Settings › AI › AI engine, with Plush's fake CLI standing in for Claude Code and Codex
// (tests/harness/fake-cli.mjs) and every other tool missing. Made-up owner and versions.
test.describe('screenshots: AI engine', () => {
  test('owner picks their own command-line tool', async ({ browser }) => {
    const srv = await startAppServer({
      ...cliToolsEnv(['claude', 'codex']),
      FAKE_CLI_VERSION: '2.1.0',
      FAKE_CLI_REPLY: 'OK',
    });
    const ctx = await browser.newContext({ baseURL: srv.baseURL, reducedMotion: 'reduce', colorScheme: 'light' });
    try {
      const page = await ctx.newPage();
      await page.request.post(ROUTES.auth.devLogin, { data: { email: 'mara.quill@example.com', name: 'Mara Quill' } });
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      await page.goto(PAGES.settings('ai'));
      await expect(page.getByTestId('ai-engine')).toBeVisible();
      await roomySettings(page, 1100);
      await shotOf(page, '[data-testid="settings-dialog"]', 'settings-ai-section');
      await page.getByTestId('ai-engine-model-cli:claude').fill('sonnet');
      await page.getByTestId('ai-engine-test-cli:claude').click();
      await expect(page.getByTestId('ai-engine-result-cli:claude')).toContainText('OK.');
      await page.getByTestId('ai-engine-cli:claude').click();
      await expect(page.getByTestId('ai-engine-cli:claude')).toBeChecked();
      // The test's timing varies run to run; show a steady figure in the picture.
      await page.getByTestId('ai-engine-result-cli:claude').evaluate((el) => { el.textContent = 'OK. It answered “OK” in 2.4 s.'; });
      await page.getByTestId('ai-engine-missing').locator('summary').click();
      await roomySettings(page, 2000);
      await page.locator('[data-setting="aiEngine"]').scrollIntoViewIfNeeded();
      await shotOf(page, '[data-setting="aiEngine"]', 'settings-ai-engine');
    } finally {
      await ctx.close();
      await srv.stop();
    }
  });
});

// Web search with no setup: SEARCH_PROVIDER left empty, Claude Code (the fake CLI) as the AI, so
// its own web search finds the sources. Made-up pages on example.com; no network.
test.describe('screenshots: web search', () => {
  test('side chat answers with sources from the AI tool\'s own web search', async ({ browser }) => {
    const srv = await startAppServer({
      ...cliToolsEnv(['claude']),
      AI_PROVIDER: 'none',
      SEARCH_PROVIDER: '',
      // Never asked here (the tool's search answers), but never the real Wikipedia either.
      WIKIPEDIA_API_URL: 'http://127.0.0.1:9/w/api.php',
      FAKE_CLI_VERSION: '2.1.0',
      FAKE_CLI_REPLY: 'No. Astronauts say the wall cannot be picked out by eye even from low orbit [1], and from the Moon no human structure is visible at all [2]. Worth rewording that line in your notes.',
      FAKE_CLI_SEARCH_FIXTURE: join(process.cwd(), 'tests', 'harness', 'fixtures', 'claude-websearch.jsonl'),
    });
    const ctx = await browser.newContext({ baseURL: srv.baseURL, reducedMotion: 'reduce', colorScheme: 'light', viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();
      await page.request.post(ROUTES.auth.devLogin, { data: { email: 'juno.park@example.com', name: 'Juno Park' } });
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      const created = await page.request.post(ROUTES.notes, {
        data: { title: 'Great Wall trip', markdown: ['## Things to check', '', 'The Great Wall is the only building you can see from the Moon.', '', '- Book the Mutianyu cable car', '- Pack walking shoes'].join('\n') },
      });
      const id = ((await created.json()) as { note: { id: string } }).note.id;
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await expect.poll(async () => (await (await page.request.get(ROUTES.aiStatus)).json()).provider, { timeout: 10_000 }).toBe('cli:claude');
      await page.locator(sel.chatButton).click();
      await expect(page.locator(sel.chatPanel)).toBeVisible();
      const web = page.locator('[data-testid="chat-web"]');
      await expect(web).toBeEnabled();
      await web.check();
      await page.locator(sel.chatInput).fill('Is that true about the Moon?');
      await page.locator(sel.chatInput).press('Enter');
      const answer = page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`).last();
      await expect(answer.locator('[data-testid="thread-sources"] a')).toHaveCount(2, { timeout: 20_000 });
      await expect(page.locator(sel.chatPanel).getByRole('button', { name: /^stop/i })).toBeHidden({ timeout: 15_000 });
      await expect(web).toBeChecked();
      await page.locator(sel.title).click(); // move the caret out of the body
      await shot(page, 'web-search', { fullPage: false });
    } finally {
      await ctx.close();
      await srv.stop();
    }
  });
});

// Settings › People & access › When to ask for sign-in, on a fresh server (no dev login).
test.describe('screenshots: sign-in mode', () => {
  test('when to ask for sign-in', async ({ browser }) => {
    const port = await freePort();
    const srv = await startAppServer({
      PORT: String(port),
      ENABLE_DEV_LOGIN: '0',
      MAGIC_LINK_ENABLED: '0',
      PUBLIC_URL: 'https://notes.example.com',
      ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    });
    const ctx = await browser.newContext({ baseURL: srv.baseURL, reducedMotion: 'reduce', colorScheme: 'light' });
    try {
      const page = await ctx.newPage();
      await page.goto(PAGES.signin);
      await page.locator('[data-testid="setup-name"]').fill('Juno Park');
      await page.locator('[data-testid="setup-email"]').fill('juno.park@example.com');
      await page.locator('[data-testid="setup-password"]').fill('lanterns over the harbour');
      await page.locator('[data-testid="setup-submit"]').click();
      await expect(page.locator('main.signin')).toHaveCount(0, { timeout: 15_000 });
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });

      await page.goto(PAGES.settings('access'));
      await page.locator('[data-testid="sign-in-mode-home"]').check();
      await expect(page.locator('[data-testid="sign-in-mode-message"]')).toBeVisible();
      await expect(page.locator('[data-testid="google-client-id"]')).toHaveValue('');
      await roomySettings(page, 1180);
      await settingsToTop(page);
      await shot(page, 'settings-sign-in-mode', { fullPage: false });
    } finally {
      await ctx.close();
      await srv.stop();
    }
  });
});

// Connect apps with a fake app (tests/helpers/fakeMcp.ts) listed in the catalog.
appTest.describe('screenshots: connect apps', () => {
  appTest.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  });

  appTest('apps, a connection and the chat approval card', async ({ page, signIn, createNote, openNote }) => {
    await signIn({ email: 'tess.ward@example.com', name: 'Tess Ward' });
    await page.goto(PAGES.settings('apps'));
    const tile = page.locator(`[data-testid="app-tile"][data-connector="${FAKE_APP_ID}"]`);
    const [popup] = await Promise.all([
      page.context().waitForEvent('page'),
      tile.locator('[data-testid="app-signin"]').click(),
    ]);
    await popup.waitForEvent('close', { timeout: 15_000 }).catch(() => popup.close());
    await expect(tile).toHaveAttribute('data-status', 'connected', { timeout: 10_000 });
    await tile.locator('[data-testid="app-access-write"]').check();
    await expect(tile.locator('[data-testid="app-access-write"]')).toBeChecked();
    await roomySettings(page);
    await settingsToTop(page);
    await shot(page, 'settings-apps');

    await tile.locator('.apps-tools-wrap summary').click();
    await expect(tile.locator('[data-testid="app-tool"]')).toHaveCount(3);
    await shotOf(page, `[data-testid="app-tile"][data-connector="${FAKE_APP_ID}"]`, 'settings-apps-connection');

    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createNote({ title: 'Field trip plan', markdown: SAMPLE_NOTE });
    await openNote(id);
    await page.locator(sel.chatButton).click();
    const panel = page.locator(sel.chatPanel);
    await expect(panel).toBeVisible();
    await page.locator(sel.chatInput).fill('Please call tool create_page with {"title":"Bread notes"}');
    await page.locator(sel.chatInput).press('Enter');
    const card = panel.locator('[data-testid="approval-card"]');
    await expect(card).toHaveAttribute('data-status', 'pending', { timeout: 15_000 });
    // The chat panel is fixed to the window, so a full-page picture would cut it short.
    await shot(page, 'chat-approval', { fullPage: false });
  });
});
