// OWNER: S18 voice. Dictation with a fake SpeechRecognition, and read-aloud through a stubbed
// speechSynthesis (the e2e server runs without TTS_MODEL, so the browser voice is the fallback).
import type { Page } from '@playwright/test';
import { test, expect, sel, typeAtEnd } from './fixtures/test';
import { MOCK_FACTS } from '../shared/ai';

declare global {
  interface Window {
    __recs: { started: boolean; stopped: boolean; continuous: boolean }[];
    __emit: (text: string, isFinal?: boolean) => void;
    __spoken: string[];
  }
}

/** A controllable stand-in for the browser's speech recognition. */
async function installFakeRecognition(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Handler = ((e: unknown) => void) | null;
    class FakeRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: Handler = null;
      onerror: Handler = null;
      onend: (() => void) | null = null;
      started = false;
      stopped = false;
      constructor() { window.__recs.push(this); }
      start() { this.started = true; }
      stop() { this.stopped = true; setTimeout(() => this.onend?.(), 10); }
      abort() { this.stopped = true; }
    }
    window.__recs = [];
    window.__emit = (text: string, isFinal = true) => {
      const rec = window.__recs[window.__recs.length - 1] as unknown as FakeRecognition;
      const result = Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal });
      rec?.onresult?.({ resultIndex: 0, results: [result] });
    };
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: FakeRecognition, configurable: true, writable: true });
    Object.defineProperty(window, 'SpeechRecognition', { value: FakeRecognition, configurable: true, writable: true });
  });
}

/** Record what the browser voice is asked to say instead of making sound. */
async function stubSpeechSynthesis(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__spoken = [];
    const fake = {
      speaking: false,
      pending: false,
      paused: false,
      speak(u: SpeechSynthesisUtterance) {
        window.__spoken.push(u.text);
        setTimeout(() => u.onend?.(new Event('end') as SpeechSynthesisEvent), 10);
      },
      cancel() {},
      pause() {},
      resume() {},
      getVoices() { return []; },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      onvoiceschanged: null,
    };
    Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
  });
}

async function voiceNote(page: Page, createNote: (o?: { title?: string; markdown?: string }) => Promise<string>, markdown: string): Promise<string> {
  const id = await createNote({ title: 'Spoken', markdown });
  const r = await page.request.patch(`/api/notes/${id}`, { data: { voiceEnabled: true } });
  expect(r.ok()).toBeTruthy();
  return id;
}

async function cursorAtEnd(page: Page): Promise<void> {
  await page.locator(sel.editor).click();
  await page.keyboard.press('ControlOrMeta+End');
}

test.describe('dictation', () => {
  test('hold Alt inserts the final result at the cursor', async ({ page, signIn, createNote, openNote }) => {
    await installFakeRecognition(page);
    await signIn();
    const id = await voiceNote(page, createNote, 'Hello there');
    await openNote(id);
    await expect(page.getByTestId('voice-hint')).toContainText('double-tap for hands-free');
    await cursorAtEnd(page);

    await page.keyboard.down('Alt');
    await page.waitForFunction(() => window.__recs.length > 0 && window.__recs[0].started);
    await expect(page.getByTestId('voice-hint')).toContainText('Listening');
    await page.evaluate(() => window.__emit('said out', false));
    await expect(page.getByTestId('voice-interim')).toHaveText('said out');
    await page.evaluate(() => window.__emit('said out loud'));
    await page.keyboard.up('Alt');

    await expect(page.locator(sel.editor)).toContainText('Hello there said out loud');
    expect(await page.evaluate(() => window.__recs[0].stopped)).toBe(true);
    await expect(page.getByTestId('voice-hint')).toContainText('Hold');
  });

  test('double-tap toggles hands-free, a single tap ends it', async ({ page, signIn, createNote, openNote }) => {
    await installFakeRecognition(page);
    await signIn();
    const id = await voiceNote(page, createNote, 'Start.');
    await openNote(id);
    await cursorAtEnd(page);

    await page.keyboard.press('Alt');
    await page.keyboard.press('Alt');
    await page.waitForFunction(() => window.__recs.length === 1 && window.__recs[0].started);
    await expect(page.getByTestId('voice-hint')).toContainText('tap');
    await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => window.__emit('first idea.'));
    await page.evaluate(() => window.__emit('second idea'));
    await expect(page.locator(sel.editor)).toContainText('Start. First idea. Second idea');

    await page.waitForTimeout(500); // well past the double-tap window
    await page.keyboard.press('Alt');
    await expect(page.getByTestId('voice-mic')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => window.__recs[0].stopped)).toBe(true);
  });

  test('without speech recognition the note still works and says so quietly', async ({ page, signIn, createNote, openNote }) => {
    await page.addInitScript(() => {
      // Shadow the prototype getters so the app sees no recognition at all.
      for (const name of ['webkitSpeechRecognition', 'SpeechRecognition']) {
        Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
      }
    });
    await signIn();
    const id = await voiceNote(page, createNote, 'Plain');
    await openNote(id);
    await expect(page.getByTestId('voice-hint')).toContainText('available');
    await page.keyboard.down('Alt');
    await page.waitForTimeout(400);
    await page.keyboard.up('Alt');
    await typeAtEnd(page, ' typing still works');
    await expect(page.locator(sel.editor)).toContainText('Plain typing still works');
  });
});

test.describe('read aloud', () => {
  test('Read aloud uses speechSynthesis when the server has no TTS', async ({ page, signIn, createNote, openNote }) => {
    await stubSpeechSynthesis(page);
    await signIn();
    const status = await page.request.get('/api/speak');
    expect(await status.json()).toEqual({ available: false, voices: [] });
    const id = await createNote({ title: 'Facts', markdown: '' });
    await openNote(id);
    await typeAtEnd(page, MOCK_FACTS[0].example);
    const thread = page.locator(sel.thread).first();
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(thread.locator(sel.aiText).first()).not.toBeEmpty();

    await thread.click();
    await thread.getByTestId('thread-more').click();
    await page.getByTestId('thread-speak').click();
    await page.waitForFunction(() => window.__spoken.length > 0);
    const spoken = await page.evaluate(() => window.__spoken.join(' '));
    expect(spoken).toContain(MOCK_FACTS[0].question.slice(0, 30));
  });

  test('new margin notes are spoken when auto-speak and the note voice are on', async ({ page, signIn, createNote, openNote }) => {
    await stubSpeechSynthesis(page);
    await signIn();
    const r = await page.request.patch('/api/settings', { data: { prefs: { autoSpeak: true } } });
    expect(r.ok()).toBeTruthy();
    const id = await voiceNote(page, createNote, '');
    await openNote(id);
    await typeAtEnd(page, MOCK_FACTS[0].example);
    await expect(page.locator(sel.thread).first()).toBeVisible({ timeout: 10_000 });
    await page.waitForFunction(() => window.__spoken.length > 0, undefined, { timeout: 8_000 });
    expect(await page.evaluate(() => window.__spoken.join(' '))).toContain(MOCK_FACTS[0].question.slice(0, 30));
  });
});
