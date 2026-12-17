// @vitest-environment jsdom
// S03 notes-sync, client side: the local-first NoteDoc against the REAL server (in-process),
// with IndexedDB from fake-indexeddb and a fetch shim that can go offline.
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as Y from 'yjs';
import { openNoteDoc, stateVectorAhead, toBase64, fromBase64, type LiveNoteDoc, type NoteDocOptions } from '../../web/src/sync/noteDoc';
import { syncStore, setSyncControls, initialSyncInfo } from '../../web/src/sync/syncState';
import { SaveStatus, describeSaveStatus } from '../../web/src/sync/SaveStatus';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { noteSession, initialNoteSession } from '../../web/src/state/noteSession';
import { BLOCK_ID_ATTR, Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import type { NoteWithState, NoteTextResponse } from '../../shared/api';

// The jsdom environment can't load node:sqlite, so the real server (tests/helpers/server.ts)
// runs in a child process and prints its URL and a signed-in cookie.
const SERVER_SCRIPT = `
const { startTestServer } = await import('./tests/helpers/server.ts');
const t = await startTestServer();
const a = await t.login('alice-web-sync@example.com');
console.log('READY ' + JSON.stringify({ url: t.url, cookie: a.cookie }));
process.stdin.on('end', async () => { await t.close(); process.exit(0); });
process.stdin.resume();
`;

let server: ChildProcess;
let baseUrl = '';
let cookie = '';
const realFetch = globalThis.fetch;
const net = { offline: false, failWith: 0 as number, calls: 0 };

async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await realFetch(baseUrl + path, {
    method,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}
const alice = {
  get: <T = any>(p: string) => call<T>('GET', p),
  post: <T = any>(p: string, b: unknown = {}) => call<T>('POST', p, b),
  del: <T = any>(p: string) => call<T>('DELETE', p),
};

beforeAll(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', SERVER_SCRIPT], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', AI_PROVIDER: 'mock', NODE_NO_WARNINGS: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('test server did not start')), 15_000);
    server.stdout!.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      const m = /READY (\{.*\})/.exec(buf);
      if (m) {
        const info = JSON.parse(m[1]) as { url: string; cookie: string };
        baseUrl = info.url;
        cookie = info.cookie;
        clearTimeout(timer);
        resolve();
      }
    });
    server.on('exit', (code) => reject(new Error(`test server exited ${code}`)));
  });
  // The browser's relative fetches go to the test server with Alice's cookie.
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    if (path.startsWith('/api/notes/') && path.endsWith('/sync')) net.calls += 1;
    if (net.offline) throw new TypeError('Failed to fetch');
    if (net.failWith && path.endsWith('/sync')) {
      return new Response(JSON.stringify({ error: 'server_error', message: 'Down for a moment.' }), { status: net.failWith, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(baseUrl + path, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), cookie } });
  }) as typeof fetch;
}, 30_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (server && server.exitCode === null) {
    const done = new Promise((r) => server.once('exit', r));
    server.stdin!.end();
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
    if (server.exitCode === null) server.kill();
  }
});

const open: LiveNoteDoc[] = [];
afterEach(() => {
  while (open.length) open.pop()!.destroy();
  net.offline = false;
  net.failWith = 0;
  noteSession.set({ ...initialNoteSession });
});

const FAST: NoteDocOptions = { debounceMs: 20, pollMs: 150, retryBaseMs: 60, maxRetryMs: 200, localTimeoutMs: 2000 };

function openDoc(id: string, state: string | null, o: NoteDocOptions = {}): LiveNoteDoc {
  const d = openNoteDoc(id, state, { ...FAST, ...o });
  open.push(d);
  return d;
}

async function until(fn: () => boolean | Promise<boolean>, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function newNote(markdown = 'Start.'): Promise<NoteWithState> {
  const res = await alice.post<NoteWithState>('/api/notes', { title: 'Client sync', markdown });
  expect(res.status).toBe(201);
  return res.body;
}

const serverText = async (id: string) => (await alice.get<NoteTextResponse>(`/api/notes/${id}/text`)).body.text;

function addParagraph(doc: Y.Doc, text: string) {
  const body = doc.getXmlFragment(Y_BODY_FIELD);
  doc.transact(() => {
    const p = new Y.XmlElement('paragraph');
    body.insert(body.length, [p]);
    p.setAttribute(BLOCK_ID_ATTR, crypto.randomUUID());
    const x = new Y.XmlText();
    p.insert(0, [x]);
    x.insert(0, text);
  });
}

function plain(doc: Y.Doc): string[] {
  return doc.getXmlFragment(Y_BODY_FIELD).toArray().map((p) =>
    (p as Y.XmlElement).toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : '')).join(''));
}

describe('helpers', () => {
  it('base64 round-trips large binary', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 31) % 256);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
  });
  it('stateVectorAhead compares per client', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.getText('x').insert(0, 'hi');
    expect(stateVectorAhead(Y.encodeStateVector(a), Y.encodeStateVector(b))).toBe(true);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(stateVectorAhead(Y.encodeStateVector(a), Y.encodeStateVector(b))).toBe(false);
    b.getText('x').insert(0, 'yo');
    expect(stateVectorAhead(Y.encodeStateVector(a), Y.encodeStateVector(b))).toBe(false);
  });
});

describe('openNoteDoc', () => {
  it('loads the server state, saves a local edit and reports saved', async () => {
    const { note, state } = await newNote('Hello from the server.');
    noteSession.patch({ noteId: note.id, meta: note });
    const d = openDoc(note.id, state);
    await d.whenLocalReady;
    expect(plain(d.ydoc)).toEqual(['Hello from the server.']);
    expect(d.ydoc.getText(Y_TITLE_FIELD).toString()).toBe('Client sync');

    addParagraph(d.ydoc, 'Typed in the browser.');
    expect(d.hasUnsyncedChanges()).toBe(true);
    await until(() => d.status === 'saved' && !d.hasUnsyncedChanges(), 5000, 'saved');
    expect(await serverText(note.id)).toBe('Hello from the server.\n\nTyped in the browser.');
    expect(noteSession.get().saveStatus).toBe('saved');
    expect(noteSession.get().lastSavedAt).toBeGreaterThan(0);
    expect(noteSession.get().meta?.revision).toBe(1);
    expect(syncStore.get()).toMatchObject({ noteId: note.id, status: 'saved', unsynced: false, deleted: false });
  });

  it('offline edit: shows offline, survives a reload from IndexedDB, then syncs when back online', async () => {
    const { note, state } = await newNote('Before the tunnel.');
    const d1 = openDoc(note.id, state);
    await d1.whenLocalReady;
    await until(() => d1.status === 'saved', 3000, 'first sync');

    net.offline = true;
    addParagraph(d1.ydoc, 'Written offline.');
    await until(() => d1.status === 'offline', 3000, 'offline status');
    expect(syncStore.get().status).toBe('offline');
    expect(syncStore.get().localOk).toBe(true);
    expect(d1.hasUnsyncedChanges()).toBe(true);
    expect(await d1.flush()).toBe(false);
    // the leave-page guard is up while unsynced
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);

    // "reload" while still offline: drop the doc, open a fresh one from the stale server state
    await new Promise((r) => setTimeout(r, 50)); // let IndexedDB finish its write
    d1.destroy();
    open.splice(open.indexOf(d1), 1);
    const stale = (await (async () => { net.offline = false; const r = await alice.get<NoteWithState>(`/api/notes/${note.id}`); net.offline = true; return r.body.state; })());
    expect(await serverText(note.id)).toBe('Before the tunnel.'); // the server never got it
    const d2 = openDoc(note.id, stale);
    await d2.whenLocalReady;
    expect(plain(d2.ydoc)).toEqual(['Before the tunnel.', 'Written offline.']);
    await until(() => d2.status === 'offline', 3000, 'offline after reload');

    // back online: the 'online' event pushes it
    net.offline = false;
    window.dispatchEvent(new Event('online'));
    await until(() => d2.status === 'saved', 3000, 'saved after online');
    expect(await serverText(note.id)).toBe('Before the tunnel.\n\nWritten offline.');
    const ev2 = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(false);
  });

  it('retries with backoff on its own after server errors, then recovers', async () => {
    const { note, state } = await newNote('Steady.');
    const d = openDoc(note.id, state);
    await d.whenLocalReady;
    await until(() => d.status === 'saved', 3000, 'first sync');
    net.failWith = 503;
    addParagraph(d.ydoc, 'During the outage.');
    await until(() => d.status === 'error', 3000, 'error status');
    expect(syncStore.get().problem).toBe('server');
    expect(syncStore.get().retryAt).toBeGreaterThan(0);
    const callsDuring = net.calls;
    await new Promise((r) => setTimeout(r, 400));
    expect(net.calls - callsDuring).toBeGreaterThan(0); // retried by itself
    expect(net.calls - callsDuring).toBeLessThan(12); // with backoff, not a hot loop
    net.failWith = 0;
    await until(() => d.status === 'saved', 3000, 'recovered');
    expect(await serverText(note.id)).toBe('Steady.\n\nDuring the outage.');
  });

  it('two docs on one note (no shared channel) both keep their text through the server', async () => {
    const { note, state } = await newNote('Shared.');
    const a = openDoc(note.id, state, { broadcast: false, persist: false });
    const b = openDoc(note.id, state, { broadcast: false, persist: false });
    await Promise.all([a.whenLocalReady, b.whenLocalReady]);
    // concurrent edits in the same paragraph and new paragraphs
    const textOf = (d: LiveNoteDoc) => ((d.ydoc.getXmlFragment(Y_BODY_FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText);
    textOf(a).insert(0, 'A says: ');
    textOf(b).insert(textOf(b).length, ' B agrees.');
    addParagraph(a.ydoc, 'Only in A.');
    addParagraph(b.ydoc, 'Only in B.');
    await until(async () => {
      const pa = plain(a.ydoc).join('|');
      return pa === plain(b.ydoc).join('|') && pa.includes('Only in A.') && pa.includes('Only in B.') && !a.hasUnsyncedChanges() && !b.hasUnsyncedChanges();
    }, 6000, 'convergence');
    expect(plain(a.ydoc)[0]).toBe('A says: Shared. B agrees.');
    const text = await serverText(note.id);
    expect(text).toContain('A says: Shared. B agrees.');
    expect(text).toContain('Only in A.');
    expect(text).toContain('Only in B.');
  });

  it('tabs share edits instantly over BroadcastChannel, even offline', async () => {
    const { note, state } = await newNote('Tabs.');
    const a = openDoc(note.id, state, { persist: false, pollMs: 60_000 });
    const b = openDoc(note.id, state, { persist: false, pollMs: 60_000 });
    await Promise.all([a.whenLocalReady, b.whenLocalReady]);
    net.offline = true;
    addParagraph(a.ydoc, 'From tab A.');
    await until(() => plain(b.ydoc).includes('From tab A.'), 3000, 'broadcast');
    addParagraph(b.ydoc, 'From tab B.');
    await until(() => plain(a.ydoc).includes('From tab B.'), 3000, 'broadcast back');
    expect(plain(a.ydoc)).toEqual(plain(b.ydoc));
    net.offline = false;
    expect(await a.flush()).toBe(true);
    expect(await serverText(note.id)).toBe('Tabs.\n\nFrom tab A.\n\nFrom tab B.');
  });

  it('a note deleted elsewhere: keeps the text, says so, and Restore resumes syncing', async () => {
    const { note, state } = await newNote('Keep me.');
    const d = openDoc(note.id, state);
    await d.whenLocalReady;
    await until(() => d.status === 'saved', 3000, 'first sync');
    await alice.del(`/api/notes/${note.id}`);
    addParagraph(d.ydoc, 'Typed after the delete.');
    await until(() => syncStore.get().deleted, 3000, 'deleted flag');
    expect(plain(d.ydoc)).toContain('Typed after the delete.');
    expect(d.hasUnsyncedChanges()).toBe(true);
    const before = net.calls;
    await new Promise((r) => setTimeout(r, 300));
    expect(net.calls).toBe(before); // stops syncing a deleted note
    expect(await d.restore()).toBe(true);
    expect(syncStore.get().deleted).toBe(false);
    await until(() => d.status === 'saved' && !d.hasUnsyncedChanges(), 3000, 'saved after restore');
    expect(await serverText(note.id)).toBe('Keep me.\n\nTyped after the delete.');
  });

  it('flush pushes immediately and resolves true; destroy leaves no timers or listeners', async () => {
    const { note, state } = await newNote('Flush.');
    const d = openDoc(note.id, state, { debounceMs: 10_000, pollMs: 60_000 });
    await d.whenLocalReady;
    addParagraph(d.ydoc, 'Now.');
    expect(await d.flush()).toBe(true);
    expect(await serverText(note.id)).toBe('Flush.\n\nNow.');
    d.destroy();
    open.splice(open.indexOf(d), 1);
    const before = net.calls;
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 100));
    expect(net.calls).toBe(before);
    expect(syncStore.get().noteId).toBeNull();
  });

  it('pulls remote changes on the poll and on focus', async () => {
    const { note, state } = await newNote('Pull.');
    const d = openDoc(note.id, state, { pollMs: 60_000, persist: false, broadcast: false });
    await d.whenLocalReady;
    await until(() => d.status === 'saved', 3000, 'first sync');
    // another device writes through the API
    const other = new Y.Doc();
    Y.applyUpdate(other, fromBase64(state));
    addParagraph(other, 'From another device.');
    const res = await alice.post(`/api/notes/${note.id}/sync`, {
      update: toBase64(Y.encodeStateAsUpdate(other, Y.encodeStateVectorFromUpdate(fromBase64(state)))),
      stateVector: toBase64(Y.encodeStateVector(other)),
    });
    expect(res.status).toBe(200);
    window.dispatchEvent(new Event('focus'));
    await until(() => plain(d.ydoc).includes('From another device.'), 3000, 'pull on focus');
    expect(d.hasUnsyncedChanges()).toBe(false);
  });

  it('opens without a server state (offline-born note) and pushes everything later', async () => {
    const { note } = await newNote('');
    const d = openDoc(note.id, null, { persist: false, broadcast: false });
    await d.whenLocalReady;
    await until(() => d.status === 'saved', 3000, 'pulled');
    expect(d.ydoc.getText(Y_TITLE_FIELD).toString()).toBe('Client sync');
    addParagraph(d.ydoc, 'More.');
    expect(await d.flush()).toBe(true);
    expect(await serverText(note.id)).toBe('\n\nMore.');
  });
});

describe('SaveStatus', () => {
  afterEach(() => {
    cleanup();
    setSyncControls(null);
    syncStore.set({ ...initialSyncInfo });
  });

  it('maps every state to calm words', () => {
    const base = { ...initialSyncInfo, noteId: 'n1' };
    expect(describeSaveStatus({ ...base, status: 'idle' }).label).toBe('');
    expect(describeSaveStatus({ ...base, status: 'saving' }).label).toBe('Saving…');
    expect(describeSaveStatus({ ...base, status: 'saved', lastSavedAt: Date.now() }).label).toBe('Saved');
    expect(describeSaveStatus({ ...base, status: 'offline' }).label).toBe('Saved on this device');
    expect(describeSaveStatus({ ...base, status: 'offline', localOk: false }).label).toBe('Offline · not saved yet');
    expect(describeSaveStatus({ ...base, status: 'error', problem: 'server' })).toMatchObject({ label: "Couldn't reach the server · Saved on this device", action: 'retry' });
    expect(describeSaveStatus({ ...base, status: 'error', problem: 'too_large' }).label).toContain('Too large to sync');
    expect(describeSaveStatus({ ...base, status: 'error', problem: 'signed_out' }).label).toContain('Signed out');
    expect(describeSaveStatus({ ...base, status: 'error', deleted: true })).toMatchObject({ label: 'This note was deleted in another window', action: 'restore' });
  });

  it('renders the offline state with its test id and an accessible status role', () => {
    syncStore.set({ ...initialSyncInfo, noteId: 'n1', status: 'offline' });
    render(createElement(SaveStatus));
    const el = screen.getByTestId('save-status');
    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('data-state')).toBe('offline');
    expect(el.textContent).toContain('Saved on this device');
    expect(screen.getByRole('button', { name: 'Retry now' })).toBeTruthy();
  });

  it('waits a moment before saying "Saving…" so typing does not flicker', async () => {
    syncStore.set({ ...initialSyncInfo, noteId: 'n1', status: 'saved', lastSavedAt: Date.now() });
    render(createElement(SaveStatus));
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
    act(() => { syncStore.patch({ status: 'saving' }); });
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
    expect(screen.getByTestId('save-status').textContent).toContain('Saving…');
    act(() => { syncStore.patch({ status: 'saved', lastSavedAt: Date.now() }); });
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
  });

  it('Retry and Restore call the open doc', async () => {
    const calls: string[] = [];
    setSyncControls({ noteId: 'n1', retry: () => calls.push('retry'), restore: async () => { calls.push('restore'); return true; } });
    syncStore.set({ ...initialSyncInfo, noteId: 'n1', status: 'error', problem: 'server' });
    render(createElement(SaveStatus));
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    act(() => { syncStore.patch({ deleted: true }); });
    expect(screen.getByTestId('save-status').textContent).toContain('This note was deleted in another window');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore' })); });
    expect(calls).toEqual(['retry', 'restore']);
  });

  it('shows nothing when idle', () => {
    render(createElement(SaveStatus));
    expect(screen.getByTestId('save-status').textContent).toBe('');
  });
});
