// Web search with no setup (SEARCH_PROVIDER left empty, so auto). Nothing here reaches the
// network: the keyless Wikipedia search asks a local stub (WIKIPEDIA_API_URL), and Claude Code is
// Plush's fake CLI replaying a recorded web search turn (FAKE_CLI_SEARCH_FIXTURE).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, sel, editorReady } from './fixtures/test';
import { startAppServer, type AppServer } from './fixtures/server';
import { cliToolsEnv } from './fixtures/cliTools';
import { PAGES, ROUTES } from '../shared/api';

const SEARCH_FIXTURE = join(process.cwd(), 'tests', 'harness', 'fixtures', 'claude-websearch.jsonl');
const CLI_ANSWER = 'No. Astronauts say the wall cannot be picked out by eye from orbit [1], and from the Moon no human structure is visible at all [2].';

interface Stub { url: string; queries: string[]; close(): Promise<void> }

/** A stand-in for the Wikipedia search API on 127.0.0.1. */
async function wikipediaStub(): Promise<Stub> {
  const queries: string[] = [];
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://stub');
    queries.push(u.searchParams.get('srsearch') ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      query: { search: [{ title: 'Lighthouse', snippet: 'A <span class="searchmatch">lighthouse</span> is a tower that guides ships.' }] },
    }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/w/api.php`,
    queries,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

async function ownerWithNote(page: Page, email: string): Promise<string> {
  expect((await page.request.post(ROUTES.auth.devLogin, { data: { email, name: 'Owner' } })).ok()).toBeTruthy();
  await page.request.patch(ROUTES.settings, { data: { onboarded: true } });
  const created = await page.request.post(ROUTES.notes, { data: { title: 'Lighthouses', markdown: 'Notes for the coast trip.' } });
  return ((await created.json()) as { note: { id: string } }).note.id;
}

async function askWithWeb(page: Page, question: string): Promise<void> {
  await page.locator(sel.chatButton).click();
  const panel = page.locator(sel.chatPanel);
  await expect(panel).toBeVisible();
  const web = page.locator('[data-testid="chat-web"]');
  await expect(web).toBeEnabled();
  await web.check();
  await page.locator(sel.chatInput).fill(question);
  await page.locator(sel.chatInput).press('Enter');
}

test.describe('web search with no setup', () => {
  let stub: Stub;
  test.beforeAll(async () => { stub = await wikipediaStub(); });
  test.afterAll(async () => { await stub?.close(); });

  test('the Web toggles are on offer, and the keyless search cites Wikipedia', async ({ browser }) => {
    const srv: AppServer = await startAppServer({ SEARCH_PROVIDER: '', WIKIPEDIA_API_URL: stub.url });
    const ctx = await browser.newContext({ baseURL: srv.baseURL });
    try {
      const page = await ctx.newPage();
      const id = await ownerWithNote(page, 'owner-keyless@example.com');
      const status = await (await page.request.get(ROUTES.aiStatus)).json();
      expect(status).toMatchObject({ provider: 'mock', webSearch: true });
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await expect(page.locator(sel.webToggle)).not.toHaveAttribute('aria-disabled', 'true');
      await askWithWeb(page, 'How tall is the tallest lighthouse?');
      const answer = page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`).last();
      await expect(answer).toContainText('Searched the web', { timeout: 15_000 });
      const link = answer.locator('[data-testid="thread-sources"] a').first();
      await expect(link).toHaveText('Lighthouse');
      await expect(link).toHaveAttribute('href', `${new URL(stub.url).origin}/wiki/Lighthouse`);
      expect(stub.queries).toContain('How tall is the tallest lighthouse?');
    } finally {
      await ctx.close();
      await srv.stop();
    }
  });

  test("with Claude Code as the AI, its own web search finds the sources", async ({ browser }) => {
    const srv: AppServer = await startAppServer({
      ...cliToolsEnv(['claude']),
      AI_PROVIDER: 'none',
      SEARCH_PROVIDER: '',
      WIKIPEDIA_API_URL: stub.url,
      FAKE_CLI_VERSION: '2.1.0',
      FAKE_CLI_REPLY: CLI_ANSWER,
      FAKE_CLI_SEARCH_FIXTURE: SEARCH_FIXTURE,
    });
    const ctx = await browser.newContext({ baseURL: srv.baseURL });
    try {
      const page = await ctx.newPage();
      const asked = stub.queries.length;
      const id = await ownerWithNote(page, 'owner-cli-search@example.com');
      await page.goto(PAGES.note(id));
      await editorReady(page);
      await expect.poll(async () => (await (await page.request.get(ROUTES.aiStatus)).json()).provider, { timeout: 10_000 }).toBe('cli:claude');
      await askWithWeb(page, 'Can you see the Great Wall from the Moon?');
      const answer = page.locator(`${sel.chatPanel} ${sel.chatMessage}[data-author="ai"]`).last();
      await expect(answer).toContainText('Astronauts say', { timeout: 20_000 });
      const links = answer.locator('[data-testid="thread-sources"] a');
      await expect(links).toHaveCount(2);
      await expect(links.first()).toHaveAttribute('href', 'https://www.example.com/great-wall-myth');
      expect(stub.queries.length).toBe(asked);
    } finally {
      await ctx.close();
      await srv.stop();
    }
  });
});
