// OWNER: S15 library-quickfind.
// 1) Server: searchNotes ranking, per-user scoping, short queries, FTS syntax safety, GET /api/search.
// 2) Pure client logic: quick-find parsing ("Folder / Name"), row order, folder reorder, library URLs.
// 3) UI (jsdom set up by hand in the last block, because the server tests above need plain node):
//    quick find create / "Folder / Name" / open / Mod-Backspace delete + undo; sidebar; library page.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startTestServer, insertNoteRow, type TestServer, type TestClient } from '../helpers/server';
import { searchNotes, searchTerms, ftsQuery, plainSnippet, stripMarks } from '../../server/library/search';
import { parseQuickFind, createRequestFor, createLabel, findFolder, highlightParts } from '../../web/src/sidebar/parseQuickFind';
import { arrangeItems, type QuickFindNote } from '../../web/src/sidebar/QuickFind';
import { reorderFolders, folderNameError } from '../../web/src/library/libraryStore';
import { readLibraryParams, libraryHref, editedLabel } from '../../web/src/library/LibraryPage';
import type { Folder } from '../../shared/types';

// ---------------------------------------------------------------------------------------------
// 1) server
// ---------------------------------------------------------------------------------------------

describe('searchNotes (server)', () => {
  let t: TestServer;
  let alice: TestClient;
  let bob: TestClient;
  const ids: Record<string, string> = {};

  function seed(userId: string, title: string, body: string, o: { fts?: boolean; deleted?: boolean } = {}): string {
    const id = insertNoteRow(t.ctx, userId, { title, text: body });
    if (o.fts !== false) {
      t.ctx.db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(id, userId, title, body);
    }
    if (o.deleted) t.ctx.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').run(Date.now(), id);
    return id;
  }

  beforeAll(async () => {
    t = await startTestServer();
    alice = await t.login('alice-search@example.com');
    bob = await t.login('bob-search@example.com');
    // Body-heavy match first so insertion order can't explain the ranking.
    ids.bodyHeavy = seed(alice.userId, 'Field trip log', 'The volcano was loud. Another volcano nearby. A third volcano, volcano, volcano.');
    ids.titleHit = seed(alice.userId, 'Volcano notes', 'Mostly about the bus ride and lunch.');
    ids.ai = seed(alice.userId, 'Reading list', 'An essay on AI in schools.');
    ids.cafe = seed(alice.userId, 'Mornings', 'The café on the corner opens early.');
    ids.redApple = seed(alice.userId, 'Fruit', 'A red apple and a green pear.');
    ids.redOnly = seed(alice.userId, 'Paint', 'Only red here, nothing else.');
    ids.deleted = seed(alice.userId, 'Volcano draft (deleted)', 'volcano volcano', { deleted: true });
    ids.noFts = seed(alice.userId, 'Unindexed', 'Glacier walk on Tuesday.', { fts: false });
    ids.tokyo = seed(alice.userId, '旅行', '東京で会議。');
    ids.percent = seed(alice.userId, 'Budget', 'Cut costs by 15% next year.');
    ids.bobVolcano = seed(bob.userId, 'Bob volcano secrets', 'volcano volcano volcano');
  });
  afterAll(async () => {
    await t.close();
  });

  it('ranks a title hit above notes that only mention the word in the body', () => {
    const hits = searchNotes(t.ctx, alice.userId, 'volcano');
    expect(hits.map((h) => h.noteId)).toEqual([ids.titleHit, ids.bodyHeavy]);
    expect(hits[0].rank).toBeLessThan(hits[1].rank);
  });

  it('is scoped to the user and skips deleted notes', () => {
    const a = searchNotes(t.ctx, alice.userId, 'volcano').map((h) => h.noteId);
    expect(a).not.toContain(ids.bobVolcano);
    expect(a).not.toContain(ids.deleted);
    const b = searchNotes(t.ctx, bob.userId, 'volcano').map((h) => h.noteId);
    expect(b).toEqual([ids.bobVolcano]);
    expect(searchNotes(t.ctx, bob.userId, 'café')).toEqual([]);
    expect(searchNotes(t.ctx, '', 'volcano')).toEqual([]);
  });

  it('matches word prefixes, ANDs terms, and ignores accents', () => {
    expect(searchNotes(t.ctx, alice.userId, 'volc').map((h) => h.noteId)).toContain(ids.titleHit);
    expect(searchNotes(t.ctx, alice.userId, 'red apple').map((h) => h.noteId)).toEqual([ids.redApple]);
    expect(searchNotes(t.ctx, alice.userId, 'cafe').map((h) => h.noteId)).toEqual([ids.cafe]);
  });

  it('handles 1–2 character queries with a substring match', () => {
    expect(searchNotes(t.ctx, alice.userId, 'AI').map((h) => h.noteId)).toContain(ids.ai);
    expect(searchNotes(t.ctx, alice.userId, 'zq')).toEqual([]);
    expect(searchNotes(t.ctx, alice.userId, 'x').map((h) => h.noteId)).toContain(ids.percent); // "next"
    expect(searchNotes(t.ctx, alice.userId, '東京').map((h) => h.noteId)).toEqual([ids.tokyo]);
    // A short query still never reaches another user's notes.
    expect(searchNotes(t.ctx, bob.userId, 'AI')).toEqual([]);
  });

  it('never throws on FTS syntax characters', () => {
    const nasty = ['"', '""', 'foo*', '*', '(a OR b', 'NEAR(', '-volcano', 'title:volcano', '^volcano', "it's", 'a AND', 'OR', '{}[]', '\\', '%', '_', ':', '"volcano', 'volcano"*)'];
    for (const q of nasty) {
      expect(() => searchNotes(t.ctx, alice.userId, q)).not.toThrow();
    }
    // "%" is literal, not a wildcard; "title:volcano" is just two words.
    expect(searchNotes(t.ctx, alice.userId, '%').map((h) => h.noteId)).toEqual([ids.percent]);
    expect(searchNotes(t.ctx, alice.userId, '-volcano').map((h) => h.noteId)).toContain(ids.titleHit);
    expect(searchNotes(t.ctx, alice.userId, '   ')).toEqual([]);
  });

  it('falls back to a substring match when the index has no row (or splits no words)', () => {
    expect(searchNotes(t.ctx, alice.userId, 'Glacier').map((h) => h.noteId)).toEqual([ids.noFts]);
  });

  it('returns plain snippets around the match, without highlight marks', () => {
    const [hit] = searchNotes(t.ctx, alice.userId, 'pear');
    expect(hit.noteId).toBe(ids.redApple);
    expect(hit.snippet).toContain('pear');
    expect(hit.snippet).not.toMatch(/[«»]/);
    expect(hit.title).toBe('Fruit');
  });

  it('honours excludeNoteId and limit', () => {
    expect(searchNotes(t.ctx, alice.userId, 'volcano', { excludeNoteId: ids.titleHit }).map((h) => h.noteId)).toEqual([ids.bodyHeavy]);
    expect(searchNotes(t.ctx, alice.userId, 'volcano', { limit: 1 })).toHaveLength(1);
  });

  it('a duplicate index row never shows a note twice', () => {
    t.ctx.db.prepare('INSERT INTO notes_fts (note_id, user_id, title, body) VALUES (?, ?, ?, ?)').run(ids.titleHit, alice.userId, 'Volcano notes', 'stale copy');
    const hits = searchNotes(t.ctx, alice.userId, 'volcano').map((h) => h.noteId);
    expect(hits.filter((x) => x === ids.titleHit)).toHaveLength(1);
  });

  it('GET /api/search returns the contract shape, scoped to the caller', async () => {
    const res = await alice.get(`/api/search?q=${encodeURIComponent('volcano')}`);
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toEqual({ noteId: ids.titleHit, title: 'Volcano notes', snippet: expect.any(String), folderId: null });
    const asBob = await bob.get('/api/search?q=volcano');
    expect(asBob.body.results.map((r: { noteId: string }) => r.noteId)).toEqual([ids.bobVolcano]);
    const odd = await alice.get(`/api/search?q=${encodeURIComponent('"(NEAR*')}`);
    expect(odd.status).toBe(200);
    const empty = await alice.get('/api/search');
    expect(empty.body).toEqual({ results: [] });
    const anon = await t.anon.get('/api/search?q=volcano');
    expect(anon.status).toBe(401);
  });

  it('query helpers strip syntax and quote terms', () => {
    expect(searchTerms('Hello, "wörld"* (NEAR)')).toEqual(['hello', 'world', 'near']);
    expect(ftsQuery(['a"b', 'c'])).toBe('"a""b"* AND "c"*');
    expect(stripMarks('…the «volcano»  was…')).toBe('…the volcano was…');
    expect(plainSnippet('x'.repeat(300) + ' needle here', 'needle')).toContain('needle');
  });
});

// ---------------------------------------------------------------------------------------------
// 2) pure client logic
// ---------------------------------------------------------------------------------------------

const folder = (id: string, name: string, sortOrder = 0): Folder => ({ id, name, sortOrder, createdAt: 0 });

describe('quick find parsing', () => {
  it('splits "Folder / Name"', () => {
    expect(parseQuickFind('Ideas / Plan')).toEqual({ query: 'Ideas / Plan', title: 'Plan', folder: 'Ideas' });
    expect(parseQuickFind('  Ideas   /   Big   plan ')).toEqual({ query: 'Ideas / Big plan', title: 'Big plan', folder: 'Ideas' });
    expect(parseQuickFind('Ideas/ Plan').folder).toBe('Ideas');
    expect(parseQuickFind('Ideas /Plan').folder).toBe('Ideas');
  });

  it('keeps slashes inside words as part of the title', () => {
    expect(parseQuickFind('A/B testing')).toEqual({ query: 'A/B testing', title: 'A/B testing', folder: null });
    expect(parseQuickFind('https://example.org/x').folder).toBeNull();
  });

  it('splits on the first separator only', () => {
    expect(parseQuickFind('Work / Q3 / plan')).toEqual({ query: 'Work / Q3 / plan', title: 'Q3 / plan', folder: 'Work' });
  });

  it('handles empty sides', () => {
    expect(parseQuickFind('/ Plan')).toEqual({ query: '/ Plan', title: 'Plan', folder: null });
    expect(parseQuickFind('Ideas /')).toEqual({ query: 'Ideas /', title: '', folder: 'Ideas' });
    expect(parseQuickFind('')).toEqual({ query: '', title: '', folder: null });
  });

  it('caps very long titles', () => {
    expect(parseQuickFind('x'.repeat(500)).title).toHaveLength(200);
  });

  it('builds the create request: existing folder by id (any case), new folder by path', () => {
    const folders = [folder('f1', 'Ideas')];
    expect(createRequestFor(parseQuickFind('ideas / Plan'), folders, 'n1')).toEqual({ id: 'n1', title: 'Plan', folderId: 'f1' });
    expect(createRequestFor(parseQuickFind('Recipes / Soup'), folders)).toEqual({ path: 'Recipes / Soup' });
    expect(createRequestFor(parseQuickFind('Just a title'), folders)).toEqual({ title: 'Just a title' });
    expect(findFolder([folder('f2', 'Café')], 'cafe')?.id).toBe('f2');
  });

  it('labels the create row', () => {
    const folders = [folder('f1', 'Ideas')];
    expect(createLabel(parseQuickFind('Ideas / Plan'), folders)).toEqual({ title: 'Plan', where: 'Ideas', newFolder: false });
    expect(createLabel(parseQuickFind('New / Plan'), folders)).toEqual({ title: 'Plan', where: 'New', newFolder: true });
    expect(createLabel(parseQuickFind('Ideas /'), folders).title).toBe('Untitled');
  });

  it('highlights query words without regex surprises', () => {
    expect(highlightParts('Plan the trip', 'plan')).toEqual([{ text: 'Plan', hit: true }, { text: ' the trip', hit: false }]);
    expect(highlightParts('a+b (c)', '(c')).toEqual([{ text: 'a+b (', hit: false }, { text: 'c', hit: true }, { text: ')', hit: false }]);
    expect(highlightParts('abc', '')).toEqual([{ text: 'abc', hit: false }]);
  });
});

describe('quick find row order', () => {
  const notes: QuickFindNote[] = [
    { id: 'n1', title: 'Weekly review', snippet: 'meeting', folderId: null },
    { id: 'n2', title: 'Meeting notes', snippet: '', folderId: 'f1' },
  ];
  const idOf = (name: string) => (name.toLowerCase() === 'work' ? 'f1' : null);

  it('puts Create first when no title starts with the text (so Enter creates)', () => {
    const rows = arrangeItems('meet up', notes, null, idOf);
    expect(rows[0]).toEqual({ kind: 'create' });
    expect(rows).toHaveLength(3);
  });

  it('puts a title-prefix match first (so Enter opens it) and Create last', () => {
    const rows = arrangeItems('meet', notes, null, idOf);
    expect(rows[0]).toMatchObject({ kind: 'note', note: { id: 'n2' } });
    expect(rows[rows.length - 1]).toEqual({ kind: 'create' });
  });

  it('only counts a prefix match inside the typed folder', () => {
    expect(arrangeItems('meet', notes, 'Work', idOf)[0]).toMatchObject({ kind: 'note', note: { id: 'n2' } });
    expect(arrangeItems('meet', notes, 'Home', idOf)[0]).toEqual({ kind: 'create' });
  });

  it('empty text lists notes only', () => {
    expect(arrangeItems('', notes, null, idOf).every((r) => r.kind === 'note')).toBe(true);
  });
});

describe('library helpers', () => {
  it('reorders folders and renumbers sortOrder', () => {
    const list = [folder('a', 'A', 0), folder('b', 'B', 1), folder('c', 'C', 2)];
    expect(reorderFolders(list, 'c', -1).map((f) => [f.id, f.sortOrder])).toEqual([['a', 0], ['c', 1], ['b', 2]]);
    expect(reorderFolders(list, 'a', -1).map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(reorderFolders(list, 'a', 2).map((f) => f.id)).toEqual(['b', 'c', 'a']);
  });

  it('validates folder names', () => {
    const list = [folder('a', 'Ideas')];
    expect(folderNameError('  ', list)).toMatch(/name/);
    expect(folderNameError('ideas', list)).toMatch(/already/);
    expect(folderNameError('ideas', list, 'a')).toBeNull();
    expect(folderNameError('A / B', list)).toMatch(/\//);
    expect(folderNameError('Work', list)).toBeNull();
  });

  it('round-trips library URL params', () => {
    expect(readLibraryParams('?folder=f1&sort=title&q=sea')).toEqual({ folder: 'f1', sort: 'title', q: 'sea' });
    expect(readLibraryParams('')).toEqual({ folder: null, sort: 'edited', q: '' });
    expect(libraryHref({ folder: 'none', sort: 'title', q: ' x ' })).toBe('/library?folder=none&sort=title&q=x');
    expect(libraryHref({ folder: null, sort: 'edited', q: '' })).toBe('/library');
  });

  it('labels edit times calmly', () => {
    const now = new Date('2026-06-10T12:00:00Z').getTime();
    expect(editedLabel(now - 10_000, now)).toBe('just now');
    expect(editedLabel(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(editedLabel(now - 3 * 3600_000, now)).toBe('3 h ago');
    expect(editedLabel(now - 30 * 3600_000, now)).toBe('yesterday');
  });
});

// ---------------------------------------------------------------------------------------------
// 3) UI in jsdom (globals installed by hand; modules imported fresh after that)
// ---------------------------------------------------------------------------------------------

interface FakeNote { id: string; title: string; folderId: string | null; updatedAt: number; snippet: string; deleted?: boolean }

describe('UI (jsdom)', () => {
  const added: string[] = [];
  const saved: Record<string, unknown> = {};
  let calls: { method: string; url: string; body: any }[] = [];
  let notes: FakeNote[] = [];
  let folders: Folder[] = [];
  let searchResults: (q: string) => FakeNote[] = () => [];

  // Loaded after the DOM exists.
  let RTL: typeof import('@testing-library/react');
  let React: typeof import('react');
  let QuickFindMod: typeof import('../../web/src/sidebar/QuickFind');
  let SidebarMod: typeof import('../../web/src/sidebar/Sidebar');
  let LibraryMod: typeof import('../../web/src/library/LibraryPage');
  let session: typeof import('../../web/src/state/session');
  let toast: typeof import('../../web/src/sidebar/toast');
  let lib: typeof import('../../web/src/library/libraryStore');

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  function fakeFetch(input: unknown, init: { method?: string; body?: string } = {}): Promise<Response> {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: url.pathname + url.search, body });
    const live = () => notes.filter((n) => !n.deleted);
    const p = url.pathname;
    if (p === '/api/search') return Promise.resolve(json(200, { results: searchResults(url.searchParams.get('q') ?? '').map((n) => ({ noteId: n.id, title: n.title, snippet: n.snippet, folderId: n.folderId })) }));
    if (p === '/api/folders' && method === 'GET') return Promise.resolve(json(200, { folders }));
    if (p === '/api/folders' && method === 'POST') {
      const f = folder(`f${folders.length + 10}`, body.name, 0);
      folders = [...folders, f];
      return Promise.resolve(json(201, { folder: f }));
    }
    if (p.startsWith('/api/folders/') && method === 'PATCH') return Promise.resolve(json(200, { folder: { ...folders.find((f) => p.endsWith(f.id)), ...body } }));
    if (p === '/api/notes' && method === 'GET') {
      let list = live();
      const fid = url.searchParams.get('folderId');
      if (fid) list = list.filter((n) => (fid === 'none' ? n.folderId === null : n.folderId === fid));
      list = url.searchParams.get('sort') === 'title'
        ? [...list].sort((a, b) => a.title.localeCompare(b.title))
        : [...list].sort((a, b) => b.updatedAt - a.updatedAt);
      return Promise.resolve(json(200, { notes: list.map((n) => ({ ...n, openThoughts: 0 })), nextCursor: null, total: list.length }));
    }
    if (p === '/api/notes' && method === 'POST') {
      let folderId: string | null = body.folderId ?? null;
      let title: string = body.title ?? '';
      if (body.path) {
        const [fname, ...rest] = String(body.path).split(' / ');
        let f = folders.find((x) => x.name === fname);
        if (!f) { f = folder(`f${folders.length + 10}`, fname); folders = [...folders, f]; }
        folderId = f.id;
        title = rest.join(' / ');
      }
      const n: FakeNote = { id: body.id, title, folderId, updatedAt: Date.now(), snippet: '' };
      notes = [...notes, n];
      return Promise.resolve(json(201, { note: { id: n.id, folderId, title }, state: '' }));
    }
    const del = /^\/api\/notes\/([^/]+)$/.exec(p);
    if (del && method === 'DELETE') {
      notes = notes.map((n) => (n.id === del[1] ? { ...n, deleted: true } : n));
      return Promise.resolve(json(200, { ok: true }));
    }
    const restore = /^\/api\/notes\/([^/]+)\/restore$/.exec(p);
    if (restore && method === 'POST') {
      notes = notes.map((n) => (n.id === restore[1] ? { ...n, deleted: false } : n));
      return Promise.resolve(json(200, { note: { id: restore[1] } }));
    }
    if (del && method === 'PATCH') {
      notes = notes.map((n) => (n.id === del[1] ? { ...n, ...body } : n));
      return Promise.resolve(json(200, { note: { id: del[1], folderId: body.folderId ?? null } }));
    }
    return Promise.resolve(json(404, { error: 'not_found', message: 'nope' }));
  }

  beforeAll(async () => {
    // jsdom ships no type declarations here (no @types/jsdom), so import it untyped.
    const jsdomPkg = 'jsdom';
    const { JSDOM } = (await import(/* @vite-ignore */ jsdomPkg)) as {
      JSDOM: new (html: string, o: Record<string, unknown>) => { window: Window };
    };
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    const g = globalThis as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(dom.window)) {
      if (key in g || key.startsWith('_')) continue;
      try { g[key] = (dom.window as unknown as Record<string, unknown>)[key]; added.push(key); } catch { /* read-only */ }
    }
    for (const key of ['window', 'document', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent', 'EventTarget', 'fetch']) {
      saved[key] = g[key];
      Object.defineProperty(g, key, { value: key === 'fetch' ? vi.fn(fakeFetch) : (dom.window as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
    }
    g.IS_REACT_ACT_ENVIRONMENT = true;
    vi.resetModules();
    React = await import('react');
    RTL = await import('@testing-library/react');
    QuickFindMod = await import('../../web/src/sidebar/QuickFind');
    SidebarMod = await import('../../web/src/sidebar/Sidebar');
    LibraryMod = await import('../../web/src/library/LibraryPage');
    session = await import('../../web/src/state/session');
    toast = await import('../../web/src/sidebar/toast');
    lib = await import('../../web/src/library/libraryStore');
  });

  afterAll(() => {
    RTL?.cleanup();
    const g = globalThis as Record<string, unknown>;
    for (const k of added) delete g[k];
    for (const [k, v] of Object.entries(saved)) Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  });

  function reset(o: { notes?: FakeNote[]; folders?: Folder[]; search?: (q: string) => FakeNote[] } = {}) {
    RTL.cleanup();
    calls = [];
    notes = o.notes ?? [];
    folders = o.folders ?? [];
    searchResults = o.search ?? (() => []);
    window.history.replaceState(null, '', '/');
    session.sessionStore.patch({ status: 'signedIn', user: { id: 'u1', email: 'w@example.com', displayName: 'Wren', avatarUrl: null, createdAt: 0 }, quickFindOpen: false, sidebarOpen: false });
    lib.libraryStore.set({ folders: [], recent: [], loaded: false, version: 0 });
    toast.toastStore.set({ toasts: [] });
  }

  const openQuickFind = async () => {
    const r = RTL.render(React.createElement(QuickFindMod.QuickFind));
    RTL.act(() => session.sessionStore.patch({ quickFindOpen: true }));
    const input = await RTL.screen.findByTestId('quick-find-input');
    return { ...r, input: input as HTMLInputElement };
  };
  const type = (input: HTMLElement, value: string) => RTL.act(() => { RTL.fireEvent.change(input, { target: { value } }); });
  const key = (el: Element | Window, k: string, mods: KeyboardEventInit = {}) => RTL.act(() => { RTL.fireEvent.keyDown(el, { key: k, ...mods }); });

  it('Mod-K opens quick find; Esc closes it', async () => {
    reset();
    RTL.render(React.createElement(QuickFindMod.QuickFind));
    expect(RTL.screen.queryByTestId('quick-find')).toBeNull();
    key(window, 'k', { ctrlKey: true });
    await RTL.screen.findByTestId('quick-find');
    key(RTL.screen.getByTestId('quick-find-input'), 'Escape');
    expect(RTL.screen.queryByTestId('quick-find')).toBeNull();
    expect(session.sessionStore.get().quickFindOpen).toBe(false);
  });

  it('typing a new name then Enter creates the note and opens it', async () => {
    reset({ notes: [{ id: 'old', title: 'Groceries', folderId: null, updatedAt: 1, snippet: 'milk' }], search: () => [] });
    const { input } = await openQuickFind();
    type(input, 'Brand new idea');
    const first = RTL.screen.getAllByTestId('quick-find-item')[0];
    expect(first.dataset.kind).toBe('create');
    expect(first.getAttribute('aria-selected')).toBe('true');
    key(input, 'Enter');
    await RTL.waitFor(() => expect(window.location.pathname).toMatch(/^\/n\//));
    const post = calls.find((c) => c.method === 'POST' && c.url === '/api/notes');
    expect(post?.body).toMatchObject({ title: 'Brand new idea' });
    expect(window.location.pathname).toBe(`/n/${post?.body.id}`);
    expect(RTL.screen.queryByTestId('quick-find')).toBeNull();
  });

  it('"Ideas / Plan" files the new note in the Ideas folder (new folder via path, existing by id)', async () => {
    reset();
    let { input } = await openQuickFind();
    type(input, 'Ideas / Plan');
    expect(RTL.screen.getAllByTestId('quick-find-item')[0].textContent).toContain('in Ideas (new folder)');
    key(input, 'Enter');
    await RTL.waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/notes')).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/notes')?.body).toMatchObject({ path: 'Ideas / Plan' });
    expect(notes[0]).toMatchObject({ title: 'Plan', folderId: folders[0].id });

    reset({ folders: [folder('fid', 'Ideas')] });
    ({ input } = await openQuickFind());
    await RTL.waitFor(() => expect(lib.libraryStore.get().folders).toHaveLength(1));
    type(input, 'ideas / Second');
    key(input, 'Enter');
    await RTL.waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/notes')).toBe(true));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/notes')?.body).toMatchObject({ title: 'Second', folderId: 'fid' });
  });

  it('a title match is listed first and Enter opens it', async () => {
    const meeting: FakeNote = { id: 'm1', title: 'Meeting notes', folderId: null, updatedAt: 2, snippet: 'agenda' };
    reset({ notes: [meeting], search: (q) => (q.toLowerCase().startsWith('mee') ? [meeting] : []) });
    const { input } = await openQuickFind();
    type(input, 'Meet');
    await RTL.waitFor(() => expect(RTL.screen.getAllByTestId('quick-find-item')[0].dataset.kind).toBe('note'));
    key(input, 'Enter');
    expect(window.location.pathname).toBe('/n/m1');
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/notes')).toBe(false);
  });

  it('arrows move the highlight; Mod-Enter always creates', async () => {
    const meeting: FakeNote = { id: 'm1', title: 'Meeting notes', folderId: null, updatedAt: 2, snippet: '' };
    reset({ notes: [meeting], search: () => [meeting] });
    const { input } = await openQuickFind();
    type(input, 'Meeting');
    await RTL.waitFor(() => expect(RTL.screen.getAllByTestId('quick-find-item')).toHaveLength(2));
    key(input, 'ArrowDown');
    expect(RTL.screen.getAllByTestId('quick-find-item')[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(RTL.screen.getAllByTestId('quick-find-item')[1].id);
    key(input, 'Enter', { metaKey: true });
    await RTL.waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/notes')).toBe(true));
  });

  it('Mod-Backspace deletes the highlighted note with an undo toast', async () => {
    const n: FakeNote = { id: 'd1', title: 'Old draft', folderId: null, updatedAt: 5, snippet: '' };
    reset({ notes: [n], search: () => notes.filter((x) => !x.deleted) });
    const { input } = await openQuickFind();
    // Empty box lists recent notes; the first is highlighted.
    await RTL.waitFor(() => expect(RTL.screen.getAllByTestId('quick-find-item')[0].dataset.noteId).toBe('d1'));
    key(input, 'Backspace', { ctrlKey: true });
    await RTL.waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/notes/d1')).toBe(true));
    const undo = await RTL.screen.findByTestId('lib-toast-undo');
    expect(RTL.screen.getByTestId('lib-toast').textContent).toContain('Old draft');
    await RTL.act(async () => { RTL.fireEvent.click(undo); });
    await RTL.waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/notes/d1/restore')).toBe(true));
    expect(notes[0].deleted).toBe(false);
  });

  it('sidebar is hidden by default, opens from the toggle, lists recent notes and creates a folder', async () => {
    reset({ notes: [{ id: 'r1', title: 'Trip plan', folderId: null, updatedAt: 9, snippet: '' }], folders: [folder('f1', 'Travel')] });
    RTL.render(React.createElement(SidebarMod.Sidebar));
    expect(RTL.screen.queryByTestId('sidebar')).toBeNull();
    RTL.fireEvent.click(RTL.screen.getByTestId('sidebar-toggle'));
    const bar = await RTL.screen.findByTestId('sidebar');
    expect(bar.getAttribute('aria-label')).toBeTruthy();
    await RTL.screen.findByText('Trip plan');
    expect(RTL.screen.getByTestId('sidebar-folder').textContent).toContain('Travel');

    RTL.fireEvent.click(RTL.screen.getByTestId('sidebar-new-folder'));
    const field = RTL.screen.getByTestId('sidebar-folder-input');
    RTL.fireEvent.change(field, { target: { value: 'Recipes' } });
    key(field, 'Enter');
    await RTL.waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url === '/api/folders')?.body).toEqual({ name: 'Recipes' }));
    await RTL.waitFor(() => expect(RTL.screen.getAllByTestId('sidebar-folder').map((e) => e.textContent)).toEqual(['Travel', 'Recipes']));

    // Esc closes and the toggle comes back.
    key(bar, 'Escape');
    expect(RTL.screen.queryByTestId('sidebar')).toBeNull();
    expect(RTL.screen.getByTestId('sidebar-toggle')).toBeTruthy();
  });

  it('sidebar: F2 renames a folder; the account menu opens with keyboard', async () => {
    reset({ folders: [folder('f1', 'Travel')] });
    session.sessionStore.patch({ sidebarOpen: true });
    RTL.render(React.createElement(SidebarMod.Sidebar));
    const link = await RTL.screen.findByTestId('sidebar-folder');
    key(link, 'F2');
    const field = RTL.screen.getByTestId('sidebar-folder-input') as HTMLInputElement;
    expect(field.value).toBe('Travel');
    RTL.fireEvent.change(field, { target: { value: 'Trips' } });
    key(field, 'Enter');
    await RTL.waitFor(() => expect(calls.find((c) => c.method === 'PATCH' && c.url === '/api/folders/f1')?.body).toEqual({ name: 'Trips' }));

    const acct = RTL.screen.getByTestId('account-menu');
    RTL.fireEvent.click(acct);
    const menu = RTL.screen.getByRole('menu');
    expect(RTL.within(menu).getByText('Sign out')).toBeTruthy();
    // No open note: export entries are disabled.
    expect((RTL.screen.getByTestId('account-export') as HTMLButtonElement).disabled).toBe(true);
    key(menu, 'Escape');
    expect(RTL.screen.queryByRole('menu')).toBeNull();
  });

  it('library page sorts A–Z and filters by folder chip', async () => {
    reset({
      folders: [folder('f1', 'Ideas')],
      notes: [
        { id: 'b', title: 'Banana', folderId: null, updatedAt: 3, snippet: '' },
        { id: 'a', title: 'Apple', folderId: 'f1', updatedAt: 1, snippet: '' },
        { id: 'c', title: 'Cherry', folderId: 'f1', updatedAt: 2, snippet: '' },
      ],
    });
    window.history.replaceState(null, '', '/library');
    RTL.render(React.createElement(LibraryMod.LibraryPage));
    const titles = () => RTL.screen.queryAllByTestId('library-note').map((e) => e.querySelector('.lib-row-title')?.textContent);
    await RTL.waitFor(() => expect(titles()).toEqual(['Banana', 'Cherry', 'Apple']));

    RTL.fireEvent.click(RTL.screen.getByTestId('library-sort-title'));
    await RTL.waitFor(() => expect(titles()).toEqual(['Apple', 'Banana', 'Cherry']));
    expect(RTL.screen.getByTestId('library-sort-title').getAttribute('aria-pressed')).toBe('true');
    expect(window.location.search).toContain('sort=title');

    await RTL.waitFor(() => expect(RTL.screen.getAllByTestId('library-chip').map((e) => e.textContent)).toContain('Ideas'));
    RTL.fireEvent.click(RTL.screen.getAllByTestId('library-chip').find((e) => e.textContent === 'Ideas')!);
    await RTL.waitFor(() => expect(titles()).toEqual(['Apple', 'Cherry']));
    expect(calls.some((c) => c.url.includes('folderId=f1') && c.url.includes('sort=title'))).toBe(true);
    expect(RTL.screen.getByRole('heading', { level: 1 }).textContent).toBe('Ideas');
  });
});
