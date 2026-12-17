// OWNER: S20 e2e-harness (planner contract, frozen exports). Every spec imports from here:
//   import { test, expect } from './fixtures/test';      (or '../fixtures/test')
//   test('…', async ({ page, signIn, createNote }) => { await signIn(); const id = await createNote({ markdown: '…' }); … });
// Each test gets a fresh unique user, so specs never see each other's data.
import { test as base, expect, type Page } from '@playwright/test';
import { PAGES } from '../../shared/api';

export interface Fixtures {
  /** Unique email for this test. */
  email: string;
  /** Dev-login as `email` (cookie lands in the page's context). Skips the first-run name prompt unless keepOnboarding. */
  signIn: (opts?: { name?: string; keepOnboarding?: boolean }) => Promise<{ userId: string }>;
  /** Create a note through the API and return its id. */
  createNote: (o?: { title?: string; markdown?: string }) => Promise<string>;
  /** Open a note page and wait for the editor to be ready. */
  openNote: (noteId: string) => Promise<void>;
}

let counter = 0;

export const test = base.extend<Fixtures>({
  baseURL: async ({}, use) => {
    await use(process.env.E2E_BASE_URL);
  },
  email: async ({}, use, info) => {
    counter += 1;
    await use(`e2e-${info.workerIndex}-${Date.now()}-${counter}@example.com`);
  },
  signIn: async ({ page, email }, use) => {
    await use(async (opts = {}) => {
      const r = await page.request.post('/api/auth/dev-login', { data: { email, name: opts.name ?? 'Test Writer' } });
      expect(r.ok()).toBeTruthy();
      const body = (await r.json()) as { user: { id: string } };
      if (!opts.keepOnboarding) await page.request.patch('/api/settings', { data: { onboarded: true } });
      return { userId: body.user.id };
    });
  },
  createNote: async ({ page }, use) => {
    await use(async (o = {}) => {
      const r = await page.request.post('/api/notes', { data: { title: o.title ?? 'Untitled', markdown: o.markdown ?? '' } });
      expect(r.ok()).toBeTruthy();
      return ((await r.json()) as { note: { id: string } }).note.id;
    });
  },
  openNote: async ({ page }, use) => {
    await use(async (noteId: string) => {
      await page.goto(PAGES.note(noteId));
      await editorReady(page);
    });
  },
});

/** Stable selectors shared by all specs (components must render these test ids). */
export const sel = {
  editor: '[data-testid="editor"] .ProseMirror',
  title: '[data-testid="note-title"]',
  saveStatus: '[data-testid="save-status"]',
  anchor: '.anchor',
  activeAnchor: '.anchor.is-active',
  thread: '[data-testid="thread"]',
  threadReply: '[data-testid="thread-reply"]',
  threadResolve: '[data-testid="thread-resolve"]',
  threadDismiss: '[data-testid="thread-dismiss"]',
  threadPin: '[data-testid="thread-pin"]',
  aiText: '[data-testid="ai-text"]',
  diagram: '[data-testid="diagram"]',
  modePicker: '[data-testid="mode-picker"]',
  goal: '[data-testid="goal"]',
  personaPicker: '[data-testid="persona-picker"]',
  webToggle: '[data-testid="web-toggle"]',
  voiceToggle: '[data-testid="voice-toggle"]',
  shareButton: '[data-testid="share-button"]',
  chatButton: '[data-testid="chat-button"]',
  chatPanel: '[data-testid="chat-panel"]',
  chatInput: '[data-testid="chat-input"]',
  chatMessage: '[data-testid="chat-message"]',
  selectionToolbar: '[data-testid="selection-toolbar"]',
  quickFind: '[data-testid="quick-find"]',
  sidebar: '[data-testid="sidebar"]',
  aiNotice: '[data-testid="ai-notice"]',
} as const;

export async function editorReady(page: Page): Promise<void> {
  await page.locator(sel.editor).waitFor({ state: 'visible' });
}

/** Type at the end of the document like a person (keystrokes, so read-along sees them). */
export async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.locator(sel.editor).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 5 });
}

export { expect };
