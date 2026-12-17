// OWNER: S17 web-images. Upload limits, content sniffing, per-user isolation, share reads,
// vision data URLs, and the client-side imageIdsNear helper.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startTestServer, insertNoteRow, type TestServer, type TestClient } from '../helpers/server';
import { loadImageDataUrls, visionContentParts, findSharedAsset, deleteUserAssetFiles } from '../../server/assets/store';
import { sniffImageMime, imageSize, dimensionsOk } from '../../server/assets/sniff';
import { imageIdsNear } from '../../web/src/images/imageIds';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
// A second, different PNG (2x1) so dedupe tests can tell files apart.
const PNG2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR42mNk+M/wn4GBgQEAEgQB/0iyH/4AAAAASUVORK5CYII=',
  'base64',
);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const JPEG_HEAD = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xff, 0xd9,
]);

let t: TestServer;
let alice: TestClient;
let bob: TestClient;

async function upload(c: TestClient, body: Buffer | string, type = 'image/png', noteId?: string) {
  const res = await c.fetch(`/api/assets${noteId ? `?noteId=${encodeURIComponent(noteId)}` : ''}`, {
    method: 'POST',
    headers: { 'content-type': type },
    body: typeof body === 'string' ? body : new Uint8Array(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json };
}

beforeAll(async () => {
  t = await startTestServer({ MAX_UPLOAD_BYTES: String(64 * 1024) });
  alice = await t.login('alice-assets@example.com');
  bob = await t.login('bob-assets@example.com');
});
afterAll(async () => { await t.close(); });

describe('POST /api/assets', () => {
  it('stores a PNG privately under DATA_DIR/assets/<userId>/ and returns the asset', async () => {
    const noteId = insertNoteRow(t.ctx, alice.userId);
    const r = await upload(alice, PNG, 'image/png', noteId);
    expect(r.status).toBe(201);
    expect(r.body.asset).toMatchObject({ noteId, mime: 'image/png', bytes: PNG.length });
    expect(r.body.asset.url).toBe(`/api/assets/${r.body.asset.id}`);
    const row = t.ctx.db.prepare('SELECT * FROM assets WHERE id = ?').get(r.body.asset.id) as any;
    expect(row.user_id).toBe(alice.userId);
    expect(row.storage_path.startsWith(`${alice.userId}/`)).toBe(true);
    const file = join(t.config.dataDir, 'assets', row.storage_path);
    expect(readFileSync(file).equals(PNG)).toBe(true);
  });

  it('rejects bytes that are not an image, whatever the header says (415)', async () => {
    const fake = Buffer.concat([Buffer.from('PNG but not really'), PNG.subarray(16)]);
    expect((await upload(alice, fake, 'image/png')).status).toBe(415);
    expect((await upload(alice, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/png')).status).toBe(415);
    expect((await upload(alice, '<html><script>alert(1)</script></html>', 'image/gif')).status).toBe(415);
  });

  it('rejects non-image content types, SVG included (415)', async () => {
    expect((await upload(alice, PNG, 'image/svg+xml')).status).toBe(415);
    expect((await upload(alice, PNG, 'text/plain')).status).toBe(415);
    expect((await upload(alice, PNG, 'application/octet-stream')).status).toBe(415);
  });

  it('stores the sniffed type, not the declared one', async () => {
    const r = await upload(alice, GIF, 'image/png');
    expect(r.status).toBe(201);
    expect(r.body.asset.mime).toBe('image/gif');
  });

  it('rejects oversize bodies (413) and empty ones (400)', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(64 * 1024)]);
    const r = await upload(alice, big);
    expect(r.status).toBe(413);
    expect(r.body.error).toBe('too_large');
    expect((await upload(alice, Buffer.alloc(0))).status).toBe(400);
  });

  it("refuses to attach to another user's note (404)", async () => {
    const bobsNote = insertNoteRow(t.ctx, bob.userId);
    expect((await upload(alice, PNG, 'image/png', bobsNote)).status).toBe(404);
    expect((await upload(alice, PNG, 'image/png', 'not-a-real-note-id')).status).toBe(404);
  });

  it('dedupes by sha256 per user', async () => {
    const noteId = insertNoteRow(t.ctx, alice.userId);
    const a = await upload(alice, PNG2, 'image/png', noteId);
    const b = await upload(alice, PNG2, 'image/png', noteId);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.asset.id).toBe(a.body.asset.id);
    // Same bytes in another note: a new row (so sharing that note works) but the same file.
    const other = insertNoteRow(t.ctx, alice.userId);
    const c = await upload(alice, PNG2, 'image/png', other);
    expect(c.status).toBe(201);
    expect(c.body.asset.id).not.toBe(a.body.asset.id);
    const rows = t.ctx.db.prepare('SELECT storage_path FROM assets WHERE id IN (?, ?)').all(a.body.asset.id, c.body.asset.id) as any[];
    expect(rows[0].storage_path).toBe(rows[1].storage_path);
    // Another user uploading the same bytes gets their own file.
    const d = await upload(bob, PNG2);
    const bobRow = t.ctx.db.prepare('SELECT * FROM assets WHERE id = ?').get(d.body.asset.id) as any;
    expect(bobRow.storage_path.startsWith(`${bob.userId}/`)).toBe(true);
  });

  it('requires a session', async () => {
    expect((await upload(t.anon, PNG)).status).toBe(401);
  });
});

describe('GET /api/assets/:id', () => {
  it('serves the owner with private, immutable caching and safe headers', async () => {
    const up = await upload(alice, PNG);
    const res = await alice.fetch(`/api/assets/${up.body.asset.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    const again = await alice.fetch(`/api/assets/${up.body.asset.id}`, { headers: { 'if-none-match': res.headers.get('etag')! } });
    expect(again.status).toBe(304);
  });

  it("isolation: another user can't fetch your asset (404), and nobody signed out can (401)", async () => {
    const up = await upload(alice, PNG);
    const asBob = await bob.fetch(`/api/assets/${up.body.asset.id}`);
    expect(asBob.status).toBe(404);
    const body = await asBob.text();
    expect(body).not.toContain('PNG');
    expect((await t.anon.fetch(`/api/assets/${up.body.asset.id}`)).status).toBe(401);
    expect((await alice.fetch('/api/assets/does-not-exist-123')).status).toBe(404);
    expect((await alice.fetch('/api/assets/..%2F..%2Fapp.sqlite')).status).toBe(404);
  });

  it('a live share of the containing note opens the asset; a revoked one or another note does not', async () => {
    const noteId = insertNoteRow(t.ctx, alice.userId);
    const otherNote = insertNoteRow(t.ctx, alice.userId);
    const inNote = (await upload(alice, JPEG_HEAD, 'image/jpeg', noteId)).body.asset.id as string;
    const elsewhere = (await upload(alice, GIF, 'image/gif', otherNote)).body.asset.id as string;
    const token = 'tok_' + 'a'.repeat(28);
    t.ctx.db.prepare('INSERT INTO shares (token, note_id, user_id, with_thoughts, created_at) VALUES (?, ?, ?, 0, ?)')
      .run(token, noteId, alice.userId, Date.now());

    expect(findSharedAsset(t.ctx, token, inNote)?.id).toBe(inNote);
    expect(findSharedAsset(t.ctx, token, elsewhere)).toBeNull();
    // Signed-in non-owner with the share token is served by this router too.
    const viaBob = await bob.fetch(`/api/assets/${inNote}?share=${token}`);
    expect(viaBob.status).toBe(200);
    expect(viaBob.headers.get('cache-control')).toBe('private, max-age=300');
    expect((await bob.fetch(`/api/assets/${elsewhere}?share=${token}`)).status).toBe(404);

    t.ctx.db.prepare('UPDATE shares SET revoked_at = ? WHERE token = ?').run(Date.now(), token);
    expect(findSharedAsset(t.ctx, token, inNote)).toBeNull();
    expect((await bob.fetch(`/api/assets/${inNote}?share=${token}`)).status).toBe(404);
  });
});

describe('vision inputs', () => {
  it('loadImageDataUrls returns only the user\'s own images, at most 4', async () => {
    const ids: string[] = [];
    for (const img of [PNG, PNG2, GIF, JPEG_HEAD]) {
      const noteId = insertNoteRow(t.ctx, alice.userId);
      ids.push((await upload(alice, img, 'image/png', noteId)).body.asset.id);
    }
    const bobs = (await upload(bob, PNG)).body.asset.id as string;
    const urls = await loadImageDataUrls(t.ctx, alice.userId, [bobs, 'unknown-id-xyz', ...ids, ids[0]]);
    expect(urls).toHaveLength(4);
    expect(urls[0]).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(urls[2].startsWith('data:image/gif;base64,')).toBe(true);
    expect(urls[3].startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(urls.join()).not.toContain('<');
    expect(await loadImageDataUrls(t.ctx, bob.userId, ids)).toEqual([]);
  });

  it('visionContentParts builds image_url parts only for vision providers', async () => {
    const id = (await upload(alice, PNG)).body.asset.id as string;
    const parts = await visionContentParts(t.ctx, { vision: true }, alice.userId, [id]);
    expect(parts).toEqual([{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG.toString('base64')}` } }]);
    expect(await visionContentParts(t.ctx, { vision: false }, alice.userId, [id])).toEqual([]);
    expect(await visionContentParts(t.ctx, null, alice.userId, [id])).toEqual([]);
  });

  it('deleteUserAssetFiles removes only that user\'s folder', async () => {
    const carol = await t.login('carol-assets@example.com');
    await upload(carol, PNG);
    const root = join(t.config.dataDir, 'assets');
    expect(existsSync(join(root, carol.userId))).toBe(true);
    deleteUserAssetFiles(t.ctx, carol.userId);
    expect(existsSync(join(root, carol.userId))).toBe(false);
    expect(readdirSync(join(root, alice.userId)).length).toBeGreaterThan(0);
  });
});

describe('sniffing', () => {
  it('recognises the four formats and nothing else', () => {
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(GIF)).toBe('image/gif');
    expect(sniffImageMime(JPEG_HEAD)).toBe('image/jpeg');
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8X'), Buffer.alloc(18)]);
    expect(sniffImageMime(webp)).toBe('image/webp');
    expect(sniffImageMime(Buffer.from('<svg></svg>'))).toBeNull();
    expect(sniffImageMime(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(sniffImageMime(Buffer.alloc(0))).toBeNull();
  });

  it('reads dimensions and rejects absurd ones', () => {
    expect(imageSize(PNG, 'image/png')).toEqual({ width: 1, height: 1 });
    expect(imageSize(PNG2, 'image/png')).toEqual({ width: 2, height: 1 });
    expect(imageSize(GIF, 'image/gif')).toEqual({ width: 1, height: 1 });
    expect(imageSize(JPEG_HEAD, 'image/jpeg')).toEqual({ width: 64, height: 32 });
    expect(dimensionsOk({ width: 100_000, height: 10 })).toBe(false);
    expect(dimensionsOk({ width: 10_000, height: 10_000 })).toBe(false);
    expect(dimensionsOk(null)).toBe(true);
  });

  it('a PNG header claiming 100000x100000 is refused (413)', async () => {
    const bomb = Buffer.from(PNG);
    bomb.writeUInt32BE(100_000, 16);
    bomb.writeUInt32BE(100_000, 20);
    expect((await upload(alice, bomb)).status).toBe(413);
  });
});

describe('imageIdsNear', () => {
  it('finds asset ids in block HTML, in order, without duplicates', () => {
    const html = `<p>Look <img src="/api/assets/aaaaaaaa-1111" data-asset-id="aaaaaaaa-1111"> and
      <img src="/api/assets/bbbbbbbb-2222?share=xyz"> again <img data-asset-id="aaaaaaaa-1111" src="/api/assets/aaaaaaaa-1111"></p>
      <img src="https://evil.example/x.png"><img src="/api/assets/../../etc">`;
    expect(imageIdsNear(html)).toEqual(['aaaaaaaa-1111', 'bbbbbbbb-2222']);
    expect(imageIdsNear('')).toEqual([]);
  });
});


// jsdom ships no type declarations here; load it untyped.
type JsdomCtor = new (html: string, o?: Record<string, unknown>) => { window: Window & { close(): void } };
const JSDOM_MODULE = 'jsdom';
async function loadJsdom(): Promise<JsdomCtor> {
  return ((await import(/* @vite-ignore */ JSDOM_MODULE)) as { JSDOM: JsdomCtor }).JSDOM;
}

// ---------- client: the image extension in a headless editor (jsdom set up by hand, so this
// server test file keeps the node environment for the HTTP tests above) ----------
describe('imageExtension (editor)', () => {
  const restore: Record<string, unknown> = {};
  let Editor: typeof import('@tiptap/core').Editor;
  let StarterKit: typeof import('@tiptap/starter-kit').default;
  let ext: typeof import('../../web/src/images/imageExtension');
  let dom: InstanceType<JsdomCtor>;

  beforeAll(async () => {
    const JSDOM = await loadJsdom();
    dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
    const w = dom.window as unknown as Record<string, unknown>;
    for (const k of ['window', 'document', 'navigator', 'Node', 'HTMLElement', 'Element', 'getComputedStyle', 'MutationObserver', 'DOMParser', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      restore[k] = (globalThis as Record<string, unknown>)[k];
      Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
    }
    Editor = (await import('@tiptap/core')).Editor;
    StarterKit = (await import('@tiptap/starter-kit')).default;
    ext = await import('../../web/src/images/imageExtension');
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(restore)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    dom?.window.close();
  });

  function makeEditor(upload: (f: Blob, n: string | null) => Promise<any>) {
    const element = document.createElement('div');
    document.body.append(element);
    return new Editor({
      element,
      extensions: [StarterKit.configure({ undoRedo: false }), ext.imageExtension({ noteId: 'note-1234abcd', upload })],
      content: '<p>Before after</p>',
    });
  }

  const pngFile = (size = PNG.length, type = 'image/png') => new File([new Uint8Array(Buffer.concat([PNG, Buffer.alloc(Math.max(0, size - PNG.length))]))], 'image.png', { type });

  function paste(editor: InstanceType<typeof Editor>, files: File[], text = '') {
    let prevented = false;
    const event = {
      clipboardData: { files, items: [], getData: (t: string) => (t === 'text/plain' ? text : '') },
      preventDefault: () => { prevented = true; },
    } as unknown as ClipboardEvent;
    const handled = editor.view.someProp('handlePaste', (f) => f(editor.view, event, editor.state.doc.slice(0, 0)));
    return { handled: Boolean(handled), prevented };
  }

  it('paste uploads with the note id, shows a placeholder, then inserts the asset image there', async () => {
    let resolve!: (v: any) => void;
    const calls: { noteId: string | null; type: string }[] = [];
    const editor = makeEditor((f, noteId) => {
      calls.push({ noteId, type: (f as File).type });
      return new Promise((r) => { resolve = r; });
    });
    editor.commands.setTextSelection(7); // after "Before"
    const r = paste(editor, [pngFile()]);
    expect(r).toEqual({ handled: true, prevented: true });
    expect(calls).toEqual([{ noteId: 'note-1234abcd', type: 'image/png' }]);
    expect(editor.view.dom.querySelector('[data-testid="image-uploading"]')).not.toBeNull();
    expect(editor.getHTML()).not.toContain('<img');
    // Typing elsewhere meanwhile: the placeholder's spot is mapped.
    editor.commands.insertContentAt(1, 'X');
    resolve({ asset: { id: 'asset-0001abcd', noteId: 'note-1234abcd', mime: 'image/png', bytes: 70, url: '/api/assets/asset-0001abcd', createdAt: 1 } });
    await new Promise((r2) => setTimeout(r2, 0));
    const html = editor.getHTML();
    expect(html).toMatch(/<p>XBefore<img [^>]*src="\/api\/assets\/asset-0001abcd"[^>]*> after<\/p>/);
    expect(html).toContain('data-asset-id="asset-0001abcd"');
    expect(editor.view.dom.querySelector('[data-testid="image-uploading"]')).toBeNull();
    expect(ext.imageIdsNear(html)).toEqual(['asset-0001abcd']);
    editor.destroy();
  });

  it('paste with text keeps the text (no upload); non-image pastes are left alone', () => {
    let called = 0;
    const editor = makeEditor(async () => { called += 1; return null; });
    expect(paste(editor, [pngFile()], 'cells from a spreadsheet').handled).toBe(false);
    expect(paste(editor, []).handled).toBe(false);
    expect(called).toBe(0);
    editor.destroy();
  });

  it('oversize or unsupported files are refused before upload, with a calm inline notice', () => {
    let called = 0;
    const editor = makeEditor(async () => { called += 1; return null; });
    paste(editor, [pngFile(8 * 1024 * 1024 + 1)]);
    expect(called).toBe(0);
    const err = editor.view.dom.querySelector('[data-testid="image-upload-error"]');
    expect(err?.textContent).toBe('Images can be up to 8 MB.');
    paste(editor, [pngFile(100, 'image/svg+xml')]);
    expect(called).toBe(0);
    expect(editor.getHTML()).not.toContain('<img');
    editor.destroy();
  });

  it('a failed upload removes the placeholder and shows the server message', async () => {
    const { ApiError } = await import('../../web/src/lib/api');
    const editor = makeEditor(async () => { throw new ApiError(415, 'unsupported_media_type', 'Only PNG, JPEG, GIF and WebP images can be added.', null); });
    paste(editor, [pngFile()]);
    await new Promise((r) => setTimeout(r, 0));
    expect(editor.view.dom.querySelector('[data-testid="image-uploading"]')).toBeNull();
    expect(editor.view.dom.querySelector('[data-testid="image-upload-error"]')?.textContent).toContain('Only PNG');
    expect(editor.getHTML()).not.toContain('<img');
    editor.destroy();
  });

  it('HTML with remote images drops them; our own asset images survive a round-trip', () => {
    const editor = makeEditor(async () => null);
    editor.commands.setContent('<p>a<img src="https://tracker.example/pixel.png">b<img src="/api/assets/asset-0002abcd" alt="chart">c</p>');
    const html = editor.getHTML();
    expect(html).not.toContain('tracker.example');
    expect(html).toContain('src="/api/assets/asset-0002abcd"');
    expect(html).toContain('alt="chart"');
    expect(editor.state.doc.firstChild?.childCount).toBe(3); // "ab", image, "c": inline node
    editor.destroy();
  });

  it('a share token makes images load through ?share=', () => {
    const element = document.createElement('div');
    const editor = new Editor({
      element,
      editable: false,
      extensions: [StarterKit.configure({ undoRedo: false }), ext.imageExtension({ noteId: '', shareToken: 'tok_abc' })],
      content: '<p><img src="/api/assets/asset-0003abcd"></p>',
    });
    expect(editor.getHTML()).toContain('src="/api/assets/asset-0003abcd?share=tok_abc"');
    editor.destroy();
  });
});

describe('imageExtension commands', () => {
  it('insertImageFiles (for the slash menu) uploads and inserts at the selection', async () => {
    const JSDOM = await loadJsdom();
    const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
    const saved: Record<string, unknown> = {};
    const w = dom.window as unknown as Record<string, unknown>;
    for (const k of ['window', 'document', 'navigator', 'Node', 'HTMLElement', 'Element', 'getComputedStyle', 'MutationObserver', 'DOMParser', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      saved[k] = (globalThis as Record<string, unknown>)[k];
      Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
    }
    try {
      const { Editor } = await import('@tiptap/core');
      const StarterKit = (await import('@tiptap/starter-kit')).default;
      const { imageExtension } = await import('../../web/src/images/imageExtension');
      const element = document.createElement('div');
      const editor = new Editor({
        element,
        extensions: [StarterKit.configure({ undoRedo: false }), imageExtension({ noteId: 'note-5678abcd', upload: async () => ({ asset: { id: 'asset-0009abcd', noteId: 'note-5678abcd', mime: 'image/png', bytes: 1, url: '/api/assets/asset-0009abcd', createdAt: 1 } }) })],
        content: '<p>One</p>',
      });
      editor.commands.setTextSelection(4);
      expect(editor.commands.insertImageFiles([new File([new Uint8Array(PNG)], 'a.png', { type: 'image/png' })])).toBe(true);
      expect(editor.commands.insertImageFiles([new File(['x'], 'a.txt', { type: 'text/plain' })])).toBe(false);
      await new Promise((r) => setTimeout(r, 0));
      expect(editor.getHTML()).toMatch(/<p>One<img [^>]*src="\/api\/assets\/asset-0009abcd"/);
      editor.destroy();
    } finally {
      for (const [k, v] of Object.entries(saved)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
      dom.window.close();
    }
  });
});
