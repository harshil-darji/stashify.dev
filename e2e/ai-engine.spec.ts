// The owner powers the AI with their own command-line tool. A fake tool stands in for Claude Code
// and Codex (tests/fixtures/fake-ai-cli.mjs); Grok CLI points at nothing, so it shows as missing.
import { join } from 'node:path';
import { test, expect, sel, typeAtEnd, editorReady } from './fixtures/test';
import { startAppServer, type AppServer } from './fixtures/server';
import { PAGES, ROUTES } from '../shared/api';
import { AI_ENGINE_EXPLAINER, AI_ENGINE_ROUTES } from '../shared/aiEngine';

const SENTENCE = 'The lighthouse on Pebble Point was painted green in 1907.';
const QUESTION = 'Which records say it was green that year?';

let srv: AppServer;

test.beforeAll(async () => {
  const fake = join(process.cwd(), 'tests', 'fixtures', 'fake-ai-cli.mjs');
  srv = await startAppServer({
    CLAUDE_BIN: fake,
    CODEX_BIN: fake,
    GROK_BIN: join(process.cwd(), 'tests', 'fixtures', 'no-such-grok'),
    FAKE_CLI_VERSION: '1.0.0',
    FAKE_CLI_REPLY: JSON.stringify({ say: true, notes: [{ quote: SENTENCE, kind: 'question', text: QUESTION }] }),
  });
});
test.afterAll(async () => { await srv?.stop(); });

test.describe('AI engine', () => {
  // One server: the first test's account is its owner, the second's a member.
  test.describe.configure({ mode: 'serial' });

  test('the owner picks a command-line tool, tests it, and read-along answers through it', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: srv.baseURL });
    try {
      const page = await ctx.newPage();
      // The first account on a fresh server is its owner.
      const r = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'owner-engine@example.com', name: 'Owner' } });
      expect(r.ok()).toBeTruthy();
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });

      await page.goto(PAGES.settings('profile'));
      const row = page.getByTestId('ai-engine');
      await expect(row).toBeVisible();
      await expect(page.getByText(AI_ENGINE_EXPLAINER)).toBeVisible();
      await expect(page.getByTestId('ai-engine-found-claude_cli')).toHaveText('Installed · 1.0.0');
      await expect(page.getByTestId('ai-engine-found-grok_cli')).toHaveText('Not found on this server');
      await expect(page.getByText('Sign in: Run claude in a terminal on the server, then type /login.')).toBeVisible();

      await page.getByTestId('ai-engine-test-claude_cli').click();
      await expect(page.getByTestId('ai-engine-result-claude_cli')).toContainText('OK. It answered “OK”');

      await page.getByTestId('ai-engine-claude_cli').click();
      await expect(page.getByTestId('ai-engine-claude_cli')).toBeChecked();
      await expect(page.getByTestId('ai-engine-msg')).toHaveText('Saved. Your AI now runs on Claude Code.');
      const status = await (await page.request.get(ROUTES.aiStatus)).json();
      expect(status.provider).toBe('claude_cli');

      // Read-along goes through the tool and leaves a margin note on the typed sentence.
      const created = await page.request.post(ROUTES.notes, { data: { title: 'Lighthouses', markdown: '' } });
      const id = ((await created.json()) as { note: { id: string } }).note.id;
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await typeAtEnd(page, SENTENCE);
      await expect(page.locator(sel.thread)).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator(sel.aiText).first()).toContainText(QUESTION);
      await expect(page.locator(sel.anchor).first()).toContainText('Pebble Point');
    } finally {
      await ctx.close();
    }
  });

  test('members see no AI engine row and cannot use the routes', async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: srv.baseURL });
    try {
      const page = await ctx.newPage();
      const r = await page.request.post(ROUTES.auth.devLogin, { data: { email: 'member-engine@example.com', name: 'Member' } });
      expect(r.ok()).toBeTruthy();
      await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
      expect((await page.request.get(AI_ENGINE_ROUTES.engine)).status()).toBe(403);
      expect((await page.request.post(AI_ENGINE_ROUTES.test, { data: { engine: 'claude_cli' } })).status()).toBe(403);
      await page.goto(PAGES.settings('profile'));
      await expect(page.getByTestId('own-key-save')).toBeVisible();
      await expect(page.getByTestId('ai-engine')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});
