// OWNER: S19 app-shell. POST /api/welcome: one welcome note per user, with an anchored thread.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server';
import { ROUTES } from '../../shared/api';
import { findQuote, normalizeQuote } from '../../shared/anchor';
import { MOCK_FACTS } from '../../shared/ai';
import { APP_NAME } from '../../shared/brand';
import type { NoteTextResponse, ThoughtList, WelcomeResponse } from '../../shared/api';
import { WELCOME_ERROR_SENTENCE, WELCOME_MARKDOWN, WELCOME_TITLE } from '../../server/welcome/content';

let t: TestServer;
beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.close();
});

describe('welcome content', () => {
  it('plants the shared mock fact and names the app only through brand constants', () => {
    expect(WELCOME_ERROR_SENTENCE).toBe(MOCK_FACTS[0].example);
    expect(MOCK_FACTS[0].pattern.test(WELCOME_ERROR_SENTENCE)).toBe(true);
    expect(WELCOME_MARKDOWN).toContain(WELCOME_ERROR_SENTENCE);
    expect(WELCOME_TITLE).toContain(APP_NAME);
  });
});

describe('POST /api/welcome', () => {
  it('requires a session', async () => {
    const res = await t.anon.post(ROUTES.welcome, {});
    expect(res.status).toBe(401);
  });

  it('creates one welcome note, then returns the same note', async () => {
    const u = await t.login('welcome-once@example.com');
    const first = await u.post<WelcomeResponse>(ROUTES.welcome, {});
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    expect(first.body.note.isWelcome).toBe(true);
    expect(first.body.note.title).toBe(WELCOME_TITLE);

    const second = await u.post<WelcomeResponse>(ROUTES.welcome, {});
    expect(second.body.created).toBe(false);
    expect(second.body.note.id).toBe(first.body.note.id);

    const rows = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE user_id = ? AND is_welcome = 1').get(u.userId) as { n: number };
    expect(Number(rows.n)).toBe(1);
    const threads = t.ctx.db.prepare("SELECT COUNT(*) AS n FROM thoughts WHERE user_id = ? AND origin = 'welcome'").get(u.userId) as { n: number };
    expect(Number(threads.n)).toBe(1);
  });

  it('seeds an open, answered thread anchored to the exact planted sentence', async () => {
    const u = await t.login('welcome-anchor@example.com');
    const { body } = await u.post<WelcomeResponse>(ROUTES.welcome, {});
    const noteId = body.note.id;

    const text = await u.get<NoteTextResponse>(ROUTES.noteText(noteId));
    expect(text.status).toBe(200);
    const blocks = text.body.blocks;
    expect(blocks.length).toBeGreaterThan(3);

    const list = await u.get<ThoughtList>(ROUTES.noteThoughts(noteId));
    expect(list.status).toBe(200);
    const welcome = list.body.thoughts.filter((x) => x.origin === 'welcome');
    expect(welcome).toHaveLength(1);
    const th = welcome[0];
    expect(th.status).toBe('open');
    expect(th.kind).toBe('question');
    expect(th.quote).toBe(WELCOME_ERROR_SENTENCE);

    // The block hint points at the block that really holds the sentence.
    const hinted = blocks.findIndex((b) => b.blockId === th.blockId);
    expect(hinted).toBeGreaterThanOrEqual(0);
    const hit = findQuote(blocks.map((b) => b.text), th.quote, { blockIndex: hinted, occurrence: th.occurrence });
    expect(hit).not.toBeNull();
    expect(hit!.blockIndex).toBe(hinted);
    expect(normalizeQuote(blocks[hinted].text.slice(hit!.start, hit!.end))).toBe(normalizeQuote(WELCOME_ERROR_SENTENCE));

    // AI question, the writer's reply, then an AI answer carrying the diagram.
    expect(th.messages.map((m) => m.author)).toEqual(['ai', 'user', 'ai']);
    expect(th.messages[0].text).toBe(MOCK_FACTS[0].question);
    const drawing = th.messages[2].svg ?? '';
    expect(drawing.startsWith('<svg')).toBe(true);
    expect(drawing).toContain('data-step="1"');
    expect(drawing).not.toMatch(/<script|\son\w+=|foreignObject|#[0-9a-f]{3,6}\b/i);
  });

  it('does not reseed after the welcome note is deleted', async () => {
    const u = await t.login('welcome-deleted@example.com');
    const first = await u.post<WelcomeResponse>(ROUTES.welcome, {});
    const del = await u.del(ROUTES.note(first.body.note.id));
    expect(del.status).toBe(200);
    const again = await u.post<WelcomeResponse>(ROUTES.welcome, {});
    expect(again.body.created).toBe(false);
    const rows = t.ctx.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE user_id = ? AND is_welcome = 1').get(u.userId) as { n: number };
    expect(Number(rows.n)).toBe(1);
  });

  it('keeps each user to their own welcome note', async () => {
    const a = await t.login('welcome-a@example.com');
    const b = await t.login('welcome-b@example.com');
    const na = await a.post<WelcomeResponse>(ROUTES.welcome, {});
    const nb = await b.post<WelcomeResponse>(ROUTES.welcome, {});
    expect(na.body.note.id).not.toBe(nb.body.note.id);
    const cross = await b.get(ROUTES.noteThoughts(na.body.note.id));
    expect(cross.status).toBe(404);
  });
});
