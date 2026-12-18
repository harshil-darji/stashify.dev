// OWNER: S20 e2e-harness. The cross-cutting smoke journey (PLAN.md S20 acceptance), run
// against the real production build with the deterministic mock AI. Copy comes from
// shared/ai.ts (MOCK_FACTS) and shared/brand.ts (AI_CALL_NAME); nothing is hardcoded.
import type { Page } from '@playwright/test';
import { test, expect, sel, editorReady, typeAtEnd } from '../fixtures/test';
import {
  answerNamePrompt, anchorFor, openThread, askChat, chooseReadMode, createNoteViaQuickFind, createShareLink, exportMarkdown, replyInThread, setGoal,
  threads, threadWith,
} from '../fixtures/ui';
import { MOCK_FACTS } from '../../shared/ai';
import { AI_CALL_NAME } from '../../shared/brand';
import { PAGES } from '../../shared/api';

const WELCOME_FACT = MOCK_FACTS[0];
const BOILING = MOCK_FACTS.find((f) => f.id === 'boiling')!;
const BINARY = MOCK_FACTS.find((f) => f.id === 'binary-search')!;
const LIGHTNING = MOCK_FACTS.find((f) => f.id === 'lightning')!;
const DULL = 'We walked along the river after lunch and talked about the week ahead.';
/** Longer than one read cycle: idle (1600ms) + mock delay + render. */
const QUIET_WAIT_MS = 4_500;

/** Start a fresh paragraph at the end of the note and type into it. */
async function typeParagraph(page: Page, text: string): Promise<void> {
  await typeAtEnd(page, '');
  await page.keyboard.press('Enter');
  await page.keyboard.type(text, { delay: 5 });
}

test.describe('smoke journey', () => {
  test('sign in, welcome, new note, fact, margin question, reply, resolve, chat, share, export', async ({ page, browser, baseURL, signIn, api }) => {
    test.setTimeout(150_000);

    // 1. Sign in as a brand-new user and land on the first-run welcome note.
    await signIn({ keepOnboarding: true, name: 'Sam Rivera' });
    await page.goto(PAGES.home);
    await page.waitForURL(/\/n\/[^/?]+/);
    await editorReady(page);
    await answerNamePrompt(page);
    await expect(page.locator(sel.editor)).toContainText(WELCOME_FACT.example);
    await expect(anchorFor(page, WELCOME_FACT.example).first()).toBeVisible();
    const welcomeThread = threadWith(page, WELCOME_FACT.question.slice(0, 40));
    await expect(welcomeThread).toBeVisible();
    await openThread(welcomeThread);
    await expect(welcomeThread.locator(sel.diagram)).toBeVisible();

    // 2. Create a new note from quick find.
    const noteId = await createNoteViaQuickFind(page, 'Kitchen experiments');
    await editorReady(page);
    await expect.poll(async () => (await api.note(noteId)).title).toBe('Kitchen experiments');

    // 3. Type a planted false fact: a margin question appears, anchored with a dotted underline.
    await typeAtEnd(page, `I timed the kettle this morning. ${BOILING.example}`);
    const thread = threadWith(page, BOILING.question.slice(0, 40));
    await expect(thread).toBeVisible({ timeout: 10_000 });
    const anchor = anchorFor(page, BOILING.example).first();
    await expect(anchor).toBeVisible();
    await expect(anchor).toHaveText(BOILING.example);
    const deco = await anchor.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { line: cs.textDecorationLine, style: cs.textDecorationStyle };
    });
    expect(deco.line).toContain('underline');
    expect(deco.style).toBe('dotted');
    const [a, c] = [await anchor.boundingBox(), await thread.boundingBox()];
    expect(a && c, 'anchor and card are laid out').toBeTruthy();
    expect(Math.abs(a!.y - c!.y)).toBeLessThanOrEqual(60);
    await expect.poll(async () => (await api.thoughts(noteId)).map((t) => [t.quote, t.status])).toContainEqual([BOILING.example, 'open']);

    // 4. Reply in the thread: the AI answers in the same card.
    await replyInThread(thread, 'I read 50 off a cooking thermometer.');
    await expect(thread).toContainText('I read 50 off a cooking thermometer.');
    await expect(thread.locator(sel.aiText)).toHaveCount(2, { timeout: 10_000 });

    // 5. Resolve: the card and its underline leave; the thread is kept as resolved.
    await thread.locator(sel.threadResolve).click();
    await expect(threadWith(page, BOILING.question.slice(0, 40))).toHaveCount(0);
    await expect(anchorFor(page, BOILING.example)).toHaveCount(0);
    await expect.poll(async () => (await api.thoughts(noteId)).find((t) => t.quote === BOILING.example)?.status).toBe('resolved');

    // 6. Side chat finds the planted error in the note.
    const answer = await askChat(page, 'Can you find the error in this note?');
    await expect(answer).toContainText(BOILING.example, { timeout: 15_000 });

    // 7. Export Markdown from the share dialog, then create a public link.
    const md = await exportMarkdown(page);
    expect(md.name).toMatch(/\.md$/);
    expect(md.text).toContain('Kitchen experiments');
    expect(md.text).toContain(BOILING.example);

    await createShareLink(page, { withThoughts: true });
    await expect.poll(async () => (await api.share(noteId)).url, { timeout: 10_000 }).toBeTruthy();
    const { url } = await api.share(noteId);

    // 8. The link opens signed out, read-only.
    const anon = await browser.newContext({ baseURL });
    try {
      const pub = await anon.newPage();
      await pub.goto(url!);
      await expect(pub.getByText(BOILING.example).first()).toBeVisible();
      await expect(pub.getByText('Kitchen experiments').first()).toBeVisible();
      await expect(pub.locator('[contenteditable="true"]')).toHaveCount(0);
      const robots = await pub.locator('meta[name="robots"]').getAttribute('content');
      expect(robots ?? '').toContain('noindex');
      const me = await pub.request.get('/api/auth/me');
      expect((await me.json()).user).toBeNull();
    } finally {
      await anon.close();
    }
  });

  test('a dull sentence gets silence, a false one gets a question', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn();
    const id = await createNote({ title: 'Weekend' });
    await openNote(id);
    await typeAtEnd(page, DULL);
    await page.waitForTimeout(QUIET_WAIT_MS);
    await expect(threads(page)).toHaveCount(0);
    await expect(page.locator(sel.anchor)).toHaveCount(0);
    expect(await api.thoughts(id)).toHaveLength(0);

    // The loop is alive: a planted fact in the next paragraph is noticed.
    await typeParagraph(page, LIGHTNING.example);
    await expect(threadWith(page, LIGHTNING.question.slice(0, 40))).toBeVisible({ timeout: 10_000 });
    const quotes = (await api.thoughts(id)).map((t) => t.quote);
    expect(quotes).toEqual([LIGHTNING.example]);
  });

  test('"Only when asked" stays quiet until called by name', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn();
    const id = await createNote({ title: 'Algorithms' });
    await openNote(id);
    await chooseReadMode(page, 'ask');
    await expect.poll(async () => (await api.note(id)).readMode).toBe('ask');
    await page.reload();
    await editorReady(page);

    await typeAtEnd(page, BINARY.example);
    await page.waitForTimeout(QUIET_WAIT_MS);
    await expect(threads(page)).toHaveCount(0);
    expect(await api.thoughts(id)).toHaveLength(0);

    const invocation = `${AI_CALL_NAME}, what should I check first?`;
    await typeParagraph(page, invocation);
    await expect(threads(page)).toHaveCount(1, { timeout: 10_000 });
    await expect(threads(page).first().locator(sel.aiText).first()).not.toBeEmpty();
    await expect.poll(async () => (await api.thoughts(id)).map((t) => [t.kind, t.quote])).toEqual([['answer', invocation]]);
  });

  test('a goal steers replies: "quiz me" gets questions back', async ({ page, signIn, createNote, openNote, api }) => {
    await signIn();
    const id = await createNote({ title: 'Study notes' });
    await openNote(id);
    const goal = "Quiz me, don't give me answers.";
    await setGoal(page, goal);
    await expect.poll(async () => (await api.note(id)).goal).toBe(goal);

    await typeAtEnd(page, BINARY.example);
    const thread = threadWith(page, BINARY.question.slice(0, 40));
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await replyInThread(thread, 'Tell me the answer.');
    const ai = thread.locator(sel.aiText);
    await expect(ai).toHaveCount(2, { timeout: 10_000 });
    await expect(ai.last()).toHaveText(/\?\s*$/);
  });

  test('two tabs editing the same note keep both texts', async ({ page, browser, baseURL, signIn, createNote, openNote }) => {
    test.setTimeout(90_000);
    await signIn();
    const id = await createNote({ title: 'Shared draft', markdown: 'First line.' });
    await openNote(id);

    // Another browser (merges through the server) and another tab of this browser (BroadcastChannel).
    const other = await browser.newContext({ baseURL, storageState: await page.context().storageState() });
    try {
      const tabB = await other.newPage();
      await tabB.goto(PAGES.note(id));
      await editorReady(tabB);
      const tabC = await page.context().newPage();
      await tabC.goto(PAGES.note(id));
      await editorReady(tabC);

      const A = 'Alpha written in the first tab.';
      const B = 'Beta written in another browser.';
      const C = 'Gamma written in a second tab.';
      await Promise.all([typeParagraph(page, A), typeParagraph(tabB, B), typeParagraph(tabC, C)]);

      for (const p of [page, tabB, tabC]) {
        for (const t of [A, B, C]) await expect(p.locator(sel.editor)).toContainText(t, { timeout: 20_000 });
      }
      await expect.poll(async () => {
        const r = await page.request.get(`/api/notes/${id}/text`);
        return ((await r.json()) as { text: string }).text;
      }, { timeout: 20_000 }).toMatch(new RegExp(`(?=[\\s\\S]*${A})(?=[\\s\\S]*${B})(?=[\\s\\S]*${C})`));

      await page.reload();
      await editorReady(page);
      for (const t of ['First line.', A, B, C]) await expect(page.locator(sel.editor)).toContainText(t);
    } finally {
      await other.close();
    }
  });
});
