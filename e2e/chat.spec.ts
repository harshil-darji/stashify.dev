// OWNER: S11 side-chat. The side chat against the real server (AI_PROVIDER=mock, SEARCH_PROVIDER=mock).
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';
import { ROUTES } from '../shared/api';
import type { Page } from '@playwright/test';

const FACT = MOCK_FACTS[0];
const NOTE = ['Tides follow the Moon, mostly.', '', 'The sea is big and old.'].join('\n');

async function openChat(page: Page) {
  const panel = page.locator(sel.chatPanel);
  if (!(await panel.isVisible().catch(() => false))) await page.locator(sel.chatButton).click();
  await expect(panel).toBeVisible();
  return panel;
}

async function send(page: Page, text: string) {
  const input = page.locator(sel.chatInput);
  await input.fill(text);
  await input.press('Enter');
}

const aiMessages = (page: Page) => page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`);

test.describe('side chat', () => {
  test('answers stream in, and reloading keeps the history', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Tides', markdown: NOTE });
    await openNote(id);
    const panel = await openChat(page);
    await expect(panel.locator('[data-testid="chat-starter"]')).toHaveCount(3);

    // Record every text the live answer shows while it streams.
    await page.evaluate(() => {
      const w = window as unknown as { __chatFrames: string[] };
      w.__chatFrames = [];
      const log = document.querySelector('[data-testid="chat-panel"] [role="log"]')!;
      new MutationObserver(() => {
        const live = document.querySelector('[data-testid="chat-panel"] [data-streaming="true"]');
        const t = live?.textContent ?? '';
        if (t && w.__chatFrames[w.__chatFrames.length - 1] !== t) w.__chatFrames.push(t);
      }).observe(log, { subtree: true, childList: true, characterData: true });
    });

    await send(page, 'What should I look at next?');
    // In flight: the live answer shows and Send becomes Stop (the mock waits AI_MOCK_DELAY_MS first).
    await expect(panel.locator('[data-testid="chat-stop"]')).toBeVisible();
    const answer = aiMessages(page).last();
    await expect(answer).toContainText('You asked', { timeout: 15_000 });
    await expect(panel.locator('[data-streaming="true"]')).toHaveCount(0);
    const frames = await page.evaluate(() => (window as unknown as { __chatFrames: string[] }).__chatFrames);
    expect(frames.length).toBeGreaterThan(0); // the answer was visible before it was done

    await page.reload();
    await page.locator(sel.editor).waitFor();
    const again = await openChat(page);
    await expect(again.locator(sel.chatMessage)).toHaveCount(2);
    await expect(again.locator(sel.chatMessage).first()).toContainText('What should I look at next?');
    await expect(again.locator(sel.chatMessage).last()).toContainText('You asked');
  });

  test('finds the planted error in the middle of a long note', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const paras = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} is about the garden beds and the compost pile, which take some care.`);
    paras[200] = `An old claim keeps coming back. ${FACT.example}`;
    const id = await createNote({ title: 'Long', markdown: paras.join('\n\n') });
    await openNote(id);
    await openChat(page);
    await send(page, 'Can you find the error?');
    await expect(aiMessages(page).last()).toContainText(FACT.example, { timeout: 15_000 });
    await expect(aiMessages(page).last()).toContainText(/parts of this note/);
  });

  test('declines to write the piece and offers questions instead', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Essay', markdown: 'Causes of the war: alliances, nationalism.' });
    await openNote(id);
    await openChat(page);
    await send(page, 'Write my essay for me to hand in tomorrow.');
    const answer = aiMessages(page).last();
    await expect(answer).toContainText(/won't write it/i, { timeout: 15_000 });
    await expect(answer).toContainText('?');
  });

  test('"remember…" saves to About you, visibly, with undo', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Class', markdown: 'Lesson plan for Monday.' });
    await openNote(id);
    await openChat(page);
    await send(page, 'Remember that I teach 9th grade.');
    const chip = page.locator('[data-testid="chat-memory"]');
    await expect(chip).toContainText('Saved to About you', { timeout: 15_000 });
    await expect(aiMessages(page).last()).not.toContainText('[[');
    let items = (await (await page.request.get(ROUTES.memory)).json()) as { items: { text: string }[] };
    expect(items.items.some((m) => /9th grade/.test(m.text))).toBe(true);
    await page.locator('[data-testid="chat-memory-undo"]').click();
    await expect(chip).toContainText('Removed');
    await expect.poll(async () => {
      items = (await (await page.request.get(ROUTES.memory)).json()) as { items: { text: string }[] };
      return items.items.some((m) => /9th grade/.test(m.text));
    }).toBe(false);
  });

  test('web answers keep their source for a follow-up', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Paris', markdown: 'Trip notes.' });
    await openNote(id);
    await openChat(page);
    const web = page.locator('[data-testid="chat-web"]');
    test.skip(await web.isDisabled(), 'web search is not configured on this server');
    await web.check();
    await send(page, 'How tall is the Eiffel Tower?');
    await expect(aiMessages(page).last()).toContainText('Searched the web', { timeout: 15_000 });
    await expect(aiMessages(page).last().locator('a[href^="http"]').first()).toBeVisible();
    // Wait for the first answer to finish, or Enter on the follow-up is ignored mid-stream.
    await expect(page.locator(`${sel.chatPanel} [data-streaming="true"]`)).toHaveCount(0, { timeout: 15_000 });
    await web.uncheck();
    await send(page, 'What was your source for that?');
    await expect(aiMessages(page)).toHaveCount(2);
    const follow = aiMessages(page).last();
    await expect(follow).toContainText(/source/i, { timeout: 15_000 });
    await expect(follow.locator('a[href^="http"]').first()).toBeVisible();
  });

  test('pin an answer into the margin, then clear the chat', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Pins', markdown: 'Tides follow the Moon, mostly.' });
    await openNote(id);
    await page.locator(sel.editor).getByText('Tides follow the Moon').click();
    await openChat(page);
    await send(page, 'Any thoughts?');
    await expect(aiMessages(page).last()).toContainText('You asked', { timeout: 15_000 });
    await aiMessages(page).last().locator('[data-testid="chat-pin"]').click();
    await expect(page.locator(sel.chatPanel)).toContainText('Pinned in the margin');
    await expect(page.locator(sel.thread).filter({ hasText: 'You asked' }).first()).toBeAttached();

    await page.locator('[data-testid="chat-clear"]').click();
    await page.locator('[data-testid="chat-clear-confirm"]').click();
    await expect(page.locator(`${sel.chatPanel} ${sel.chatMessage}`)).toHaveCount(0);
    await page.reload();
    await page.locator(sel.editor).waitFor();
    const panel = await openChat(page);
    await expect(panel.locator('[data-testid="chat-starter"]')).toHaveCount(3);
  });

  test('Mod-J opens and closes the drawer; writing keeps working', async ({ page, signIn, createNote, openNote }) => {
    await signIn();
    const id = await createNote({ title: 'Keys', markdown: 'Start.' });
    await openNote(id);
    await page.locator(sel.editor).click();
    await page.keyboard.press('ControlOrMeta+j');
    await expect(page.locator(sel.chatPanel)).toBeVisible();
    await page.keyboard.press('ControlOrMeta+j');
    await expect(page.locator(sel.chatPanel)).toBeHidden();
    await typeAtEnd(page, ' More words.');
    await expect(page.locator(sel.editor)).toContainText('More words.');
  });
});
