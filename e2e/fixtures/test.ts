// OWNER: S20 e2e-harness (frozen exports: test, expect, sel, editorReady, typeAtEnd). Every spec imports from here:
//   import { test, expect } from './fixtures/test';      (or '../fixtures/test')
//   test('…', async ({ page, signIn, createNote }) => { await signIn(); const id = await createNote({ markdown: '…' }); … });
// Each test gets a fresh unique user, so specs never see each other's data.
// Additions (non-breaking): signIn({ email }) override, the `api` fixture, and helpers
// `thoughtsOf`, `noteTextOf`, `pressShortcut`.
import { test as base, expect, type Page, type APIRequestContext } from '@playwright/test';
import { PAGES, ROUTES, type NoteResponse, type NoteTextResponse, type ShareState, type ThoughtList } from '../../shared/api';
import type { NotePatch, SettingsPatch } from '../../shared/api';
import type { Thought } from '../../shared/types';

/** Thin typed wrappers over the JSON API, using the page's cookies. */
export interface ApiHelpers {
  thoughts(noteId: string): Promise<Thought[]>;
  noteText(noteId: string): Promise<NoteTextResponse>;
  note(noteId: string): Promise<NoteResponse['note']>;
  patchNote(noteId: string, patch: NotePatch): Promise<void>;
  patchSettings(patch: SettingsPatch): Promise<void>;
  share(noteId: string): Promise<ShareState>;
}

export interface Fixtures {
  /** Unique email for this test. */
  email: string;
  /** Dev-login as `email` (cookie lands in the page's context). Skips the first-run name prompt unless keepOnboarding. */
  signIn: (opts?: { name?: string; keepOnboarding?: boolean; email?: string }) => Promise<{ userId: string }>;
  /** Create a note through the API and return its id. */
  createNote: (o?: { title?: string; markdown?: string }) => Promise<string>;
  /** Open a note page and wait for the editor to be ready. */
  openNote: (noteId: string) => Promise<void>;
  /** Typed JSON API helpers bound to the page's request context (shares its cookies). */
  api: ApiHelpers;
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
      const r = await page.request.post(ROUTES.auth.devLogin, { data: { email: opts.email ?? email, name: opts.name ?? 'Test Writer' } });
      expect(r.ok(), `dev-login failed: ${r.status()}`).toBeTruthy();
      const body = (await r.json()) as { user: { id: string } };
      if (!opts.keepOnboarding) await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      return { userId: body.user.id };
    });
  },
  createNote: async ({ page }, use) => {
    await use(async (o = {}) => {
      const r = await page.request.post(ROUTES.notes, { data: { title: o.title ?? 'Untitled', markdown: o.markdown ?? '' } });
      expect(r.ok(), `create note failed: ${r.status()}`).toBeTruthy();
      return ((await r.json()) as { note: { id: string } }).note.id;
    });
  },
  openNote: async ({ page }, use) => {
    await use(async (noteId: string) => {
      await page.goto(PAGES.note(noteId));
      await editorReady(page);
    });
  },
  api: async ({ page }, use) => {
    await use(apiHelpers(page.request));
  },
});

export function apiHelpers(request: APIRequestContext): ApiHelpers {
  const json = async <T>(p: Promise<import('@playwright/test').APIResponse>, what: string): Promise<T> => {
    const r = await p;
    expect(r.ok(), `${what} failed: ${r.status()}`).toBeTruthy();
    return (await r.json()) as T;
  };
  return {
    thoughts: async (id) => (await json<ThoughtList>(request.get(ROUTES.noteThoughts(id)), 'GET thoughts')).thoughts,
    noteText: (id) => json<NoteTextResponse>(request.get(ROUTES.noteText(id)), 'GET note text'),
    note: async (id) => (await json<NoteResponse>(request.get(ROUTES.note(id)), 'GET note')).note,
    patchNote: async (id, patch) => { await json(request.patch(ROUTES.note(id), { data: patch }), 'PATCH note'); },
    patchSettings: async (patch) => { await json(request.patch(ROUTES.settings, { data: patch }), 'PATCH settings'); },
    share: (id) => json<ShareState>(request.get(ROUTES.noteShare(id)), 'GET share'),
  };
}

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

/** Threads of a note, polled through the API (`expect.poll(() => thoughtsOf(page, id))`). */
export async function thoughtsOf(page: Page, noteId: string): Promise<Thought[]> {
  return apiHelpers(page.request).thoughts(noteId);
}

/** Server-derived text of a note (what the server has after sync). */
export async function noteTextOf(page: Page, noteId: string): Promise<string> {
  const t = await apiHelpers(page.request).noteText(noteId);
  return `${t.title}\n\n${t.text}`;
}

/** Press a Mod- shortcut ("k", "j", ",") the way the app expects on any platform. */
export async function pressShortcut(page: Page, key: string): Promise<void> {
  await page.keyboard.press(`ControlOrMeta+${key}`);
}

export { expect };
