// OWNER: S20 e2e-harness. UI helpers for cross-cutting specs. They target the frozen test ids
// in `sel` and the copy fixed in PLAN.md ("Reads along" / "Only when asked", Save / Skip),
// and tolerate either a native control or a button + menu, since slices own the markup.
import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, sel } from './test';

/** First-run name prompt: Skip it (or Save a name) if it shows within `waitMs`. Returns true if it showed. */
export async function answerNamePrompt(page: Page, opts: { name?: string; waitMs?: number } = {}): Promise<boolean> {
  const prompt = page.locator('[data-testid="name-prompt"]');
  const skip = page.locator('[data-testid="name-prompt-skip"]').or(page.getByRole('button', { name: /^skip/i })).first();
  try {
    await skip.waitFor({ state: 'visible', timeout: opts.waitMs ?? 5_000 });
  } catch {
    return false;
  }
  if (opts.name) {
    await page.locator('[data-testid="name-prompt-input"]').or(prompt.getByRole('textbox')).first().fill(opts.name);
    await page.locator('[data-testid="name-prompt-save"]').or(page.getByRole('button', { name: /^save/i })).first().click();
  } else {
    await skip.click();
  }
  await expect(skip).toBeHidden();
  return true;
}

/** Visible margin/inline threads (resolved and dismissed ones leave the page). */
export function threads(page: Page): Locator {
  return page.locator(sel.thread).filter({ visible: true });
}

/** The visible thread whose AI text (or anchored quote) contains `text`. */
export function threadWith(page: Page, text: string | RegExp): Locator {
  return threads(page).filter({ hasText: text });
}

/** Open a collapsed thread card (a collapsed card shows only the AI's opening messages). */
export async function openThread(thread: Locator): Promise<void> {
  if ((await thread.getAttribute('aria-current')) === 'true') return;
  await thread.click({ position: { x: 12, y: 12 } });
  await expect(thread).toHaveAttribute('aria-current', 'true');
}

/** The anchor decoration(s) over a quote. */
export function anchorFor(page: Page, quote: string): Locator {
  return page.locator(sel.anchor).filter({ hasText: quote.slice(0, 40) });
}

/** Switch the note's read mode with the header's mode picker. */
export async function chooseReadMode(page: Page, mode: 'auto' | 'ask'): Promise<void> {
  // PLAN copy is "Reads along" / "Only when asked"; the header may word the quiet mode differently.
  const label = mode === 'ask' ? /only when asked|stays quiet|quiet/i : /reads along/i;
  const picker = page.locator(sel.modePicker);
  await picker.hover();
  const tag = await picker.evaluate((el) => el.tagName);
  if (tag === 'SELECT') {
    const value = await picker.evaluate((el, src) => {
      const opt = Array.from((el as HTMLSelectElement).options).find((o) => o.value === src.mode || new RegExp(src.re, 'i').test(o.text));
      return opt?.value ?? null;
    }, { mode, re: label.source });
    expect(value, 'mode option').not.toBeNull();
    await picker.selectOption(value!);
    return;
  }
  // Native radios inside the picker.
  const radio = picker.getByRole('radio', { name: label });
  if (await radio.count()) {
    await radio.first().click();
    return;
  }
  // A button that opens a menu: prefer the option's test id, then its role and label.
  await picker.click();
  await page
    .locator(`[data-testid="mode-option-${mode}"]`)
    .or(page.getByRole('menuitemradio', { name: label }))
    .or(page.getByRole('option', { name: label }))
    .first()
    .click();
}

/** Set the note's goal ("Steer this note") through the header. */
export async function setGoal(page: Page, goal: string): Promise<void> {
  const g = page.locator(sel.goal);
  await g.hover();
  const editable = await g.evaluate((el) => el.matches('input, textarea, [contenteditable="true"]'));
  let box: Locator;
  if (editable) {
    box = g;
  } else {
    const inner = g.locator('input, textarea');
    if (await inner.count()) {
      box = inner.first();
    } else {
      await g.click();
      box = page.getByRole('textbox', { name: /steer|goal/i }).or(page.locator('[data-testid="goal"] textarea, [data-testid="goal"] input')).first();
    }
  }
  await box.fill(goal);
  await box.press('Enter');
}

/** Write a reply in a thread card and send it with Enter. */
export async function replyInThread(thread: Locator, text: string): Promise<void> {
  // The reply test id is on a button while the card is collapsed and on the textarea once open.
  const box = thread
    .locator(`textarea${sel.threadReply}, input${sel.threadReply}, [contenteditable="true"]${sel.threadReply}`)
    .or(thread.locator('textarea'))
    .first();
  if (!(await box.isVisible().catch(() => false))) {
    await thread.locator(`button${sel.threadReply}`).or(thread.locator(sel.threadReply)).first().click();
  }
  await expect(box).toBeVisible();
  await box.fill(text);
  await box.press('Enter');
}

/** Open the side chat, ask `text`, and return the locator of the last chat message. */
export async function askChat(page: Page, text: string): Promise<Locator> {
  const panel = page.locator(sel.chatPanel);
  if (!(await panel.isVisible().catch(() => false))) await page.locator(sel.chatButton).click();
  await expect(panel).toBeVisible();
  const before = await panel.locator(sel.chatMessage).count();
  const input = page.locator(sel.chatInput);
  await input.fill(text);
  await input.press('Enter');
  const msgs = panel.locator(sel.chatMessage);
  await expect(msgs).toHaveCount(before + 2, { timeout: 15_000 });
  return msgs.last();
}

/**
 * Open Share and create a link. Returns the public URL once the server has a share.
 * `withThoughts` ticks "include margin notes" when that control exists.
 */
export async function createShareLink(page: Page, opts: { withThoughts?: boolean } = {}): Promise<void> {
  const dialog = await openShareDialog(page);
  if (opts.withThoughts) {
    const toggle = dialog
      .locator('[data-testid="share-with-thoughts"]')
      .or(dialog.getByRole('checkbox', { name: /margin|notes/i }))
      .or(dialog.getByRole('switch', { name: /margin|notes/i }))
      .first();
    if (await toggle.count()) await toggle.check();
  }
  await dialog
    .locator('[data-testid="share-create"]')
    .or(dialog.getByRole('button', { name: /(create|make|get).*link/i }))
    .first()
    .click();
}

/** Open the Share dialog from the header and return it. */
export async function openShareDialog(page: Page): Promise<Locator> {
  const dialog = page.locator('[data-testid="share-dialog"]').or(page.getByRole('dialog', { name: /share/i })).first();
  if (!(await dialog.isVisible().catch(() => false))) await page.locator(sel.shareButton).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Click Export → Markdown in the share dialog; returns the downloaded file's name and text. */
export async function exportMarkdown(page: Page): Promise<{ name: string; text: string }> {
  const dialog = await openShareDialog(page);
  const button = dialog.locator('[data-testid="export-markdown"]').or(dialog.getByRole('button', { name: /^markdown/i })).first();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), text: path ? readFileSync(path, 'utf8') : '' };
}

/** Close the top overlay. */
export async function closeOverlay(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
}

/** Mod-K → type a new title → Enter: creates the note and opens it. Returns its id. */
export async function createNoteViaQuickFind(page: Page, title: string): Promise<string> {
  const from = page.url();
  await page.keyboard.press('ControlOrMeta+k');
  const qf = page.locator(sel.quickFind);
  await expect(qf).toBeVisible();
  const input = qf.locator('[data-testid="quick-find-input"]').or(qf.getByRole('combobox')).or(qf.getByRole('textbox')).first();
  await input.fill(title);
  await input.press('Enter');
  await page.waitForURL((u) => /^\/n\/[^/]+$/.test(u.pathname) && u.toString() !== from);
  await expect(qf).toBeHidden();
  return new URL(page.url()).pathname.split('/').pop()!;
}
