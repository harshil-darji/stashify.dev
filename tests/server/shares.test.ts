// OWNER: S16 share-export. Share links (tokens, revoke, isolation, public assets) and the
// client-side export pipeline (Yjs -> doc -> Markdown / HTML / read-only page), all in node.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Y from 'yjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { startTestServer, insertNoteRow, type TestServer, type TestClient } from '../helpers/server';
import { insertThought, addThoughtMessage, updateThought } from '../../server/thoughts/repo';
import { newShareToken, SHARE_TOKEN_RE } from '../../server/shares/repo';
import { cleanDocState } from '../../server/shares/publicNote';
import { Y_BODY_FIELD, Y_TITLE_FIELD } from '../../shared/doc';
import type { PublicShare, ShareState } from '../../shared/api';
import type { Thought } from '../../shared/types';
import { AI_CALL_NAME } from '../../shared/brand';
import { anchorThoughts, docFromYjsState, segmentInline, collectTextblocks, type DocNode } from '../../web/src/share/docModel';
import { docToMarkdown } from '../../web/src/share/toMarkdown';
import { docToStandaloneHtml } from '../../web/src/share/toHtml';
import { DocView } from '../../web/src/share/DocView';

// ---------- Yjs fixtures (the same shape the editor's Collaboration binding writes) ----------

type Inline = string | { t: string; m: Record<string, Record<string, unknown>> } | { el: string; attrs?: Record<string, unknown> };
interface BlockSpec { type: string; attrs?: Record<string, unknown>; inline?: Inline[]; children?: BlockSpec[] }

function fill(el: Y.XmlElement, spec: BlockSpec): void {
  for (const [k, v] of Object.entries(spec.attrs ?? {})) el.setAttribute(k, v as string);
  if (spec.children) {
    const kids = spec.children.map((c) => new Y.XmlElement(c.type));
    el.insert(0, kids);
    spec.children.forEach((c, i) => fill(kids[i], c));
    return;
  }
  // Inline: runs of text share one XmlText; inline nodes are elements.
  const groups: (Inline[] | { el: string; attrs?: Record<string, unknown> })[] = [];
  for (const piece of spec.inline ?? []) {
    if (typeof piece === 'object' && 'el' in piece) groups.push(piece);
    else {
      const last = groups[groups.length - 1];
      if (Array.isArray(last)) last.push(piece); else groups.push([piece]);
    }
  }
  const nodes = groups.map((g) => (Array.isArray(g) ? new Y.XmlText() : new Y.XmlElement(g.el)));
  el.insert(0, nodes);
  groups.forEach((g, i) => {
    const node = nodes[i];
    if (Array.isArray(g)) {
      const text = node as Y.XmlText;
      const keys = new Set(g.flatMap((p) => (typeof p === 'string' || !('m' in p) ? [] : Object.keys(p.m))));
      let at = 0;
      for (const p of g) {
        const t = typeof p === 'string' ? p : (p as { t: string }).t;
        const attrs: Record<string, unknown> = {};
        for (const k of keys) attrs[k] = typeof p === 'string' ? null : ((p as { m: Record<string, unknown> }).m[k] ?? null);
        text.insert(at, t, attrs);
        at += t.length;
      }
    } else {
      for (const [k, v] of Object.entries(g.attrs ?? {})) (node as Y.XmlElement).setAttribute(k, v as string);
    }
  });
}

function buildState(title: string, blocks: BlockSpec[], mutate?: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  doc.transact(() => {
    const frag = doc.getXmlFragment(Y_BODY_FIELD);
    const els = blocks.map((b) => new Y.XmlElement(b.type));
    frag.insert(0, els);
    blocks.forEach((b, i) => fill(els[i], b));
    doc.getText(Y_TITLE_FIELD).insert(0, title);
  });
  mutate?.(doc);
  return Y.encodeStateAsUpdate(doc);
}

const para = (id: string, ...inline: Inline[]): BlockSpec => ({ type: 'paragraph', attrs: { blockId: id }, inline });

function setNoteState(t: TestServer, noteId: string, state: Uint8Array, title: string) {
  t.ctx.db.prepare('UPDATE notes SET ydoc = ?, title = ? WHERE id = ?').run(state, title, noteId);
}

function addThread(t: TestServer, userId: string, noteId: string, quote: string, text: string, blockId: string | null = null): string {
  const id = insertThought(t.ctx, userId, { noteId, kind: 'question', origin: 'read', quote, blockId, personaId: 'persona-x', personaVersionId: 'pv-x' });
  addThoughtMessage(t.ctx, userId, { thoughtId: id, author: 'ai', text });
  return id;
}

// ---------- server ----------

describe('share links (server)', () => {
  let t: TestServer;
  let alice: TestClient;
  let bob: TestClient;
  let noteA: string;
  let noteB: string;
  let openId: string;
  let resolvedId: string;
  let dismissedId: string;
  let otherNoteThought: string;

  beforeAll(async () => {
    t = await startTestServer();
    alice = await t.login('alice-share@example.com', 'Alice Writer');
    bob = await t.login('bob-share@example.com', 'Bob');
    noteA = insertNoteRow(t.ctx, alice.userId, { title: 'Shared essay', text: 'The Great Wall is visible from the Moon.' });
    noteB = insertNoteRow(t.ctx, alice.userId, { title: 'Private diary', text: 'Secret diary entry about lunch.' });
    setNoteState(t, noteA, buildState('Shared essay', [
      para('b1', 'The Great Wall is visible from the Moon. ', { t: 'Bold claim.', m: { bold: {} } }),
      para('b2', 'A second paragraph with nothing to say.'),
    ], (doc) => {
      // Text typed and then deleted must never reach the public page.
      const frag = doc.getXmlFragment(Y_BODY_FIELD);
      const p = new Y.XmlElement('paragraph');
      frag.insert(frag.length, [p]);
      const txt = new Y.XmlText();
      p.insert(0, [txt]);
      txt.insert(0, 'DELETED-SECRET my bank pin');
      frag.delete(frag.length - 1, 1);
    }), 'Shared essay');
    setNoteState(t, noteB, buildState('Private diary', [para('c1', 'Secret diary entry about lunch.')]), 'Private diary');

    openId = addThread(t, alice.userId, noteA, 'The Great Wall is visible from the Moon.', 'How far away is the Moon, compared with the wall’s width?', 'b1');
    resolvedId = addThread(t, alice.userId, noteA, 'A second paragraph with nothing to say.', 'Resolved remark text.', 'b2');
    updateThought(t.ctx, alice.userId, resolvedId, { status: 'resolved' });
    dismissedId = addThread(t, alice.userId, noteA, 'Bold claim.', 'DISMISSED-NOTE-TEXT', 'b1');
    updateThought(t.ctx, alice.userId, dismissedId, { status: 'dismissed' });
    otherNoteThought = addThread(t, alice.userId, noteB, 'Secret diary entry about lunch.', 'OTHER-NOTE-THOUGHT');
  });
  afterAll(async () => { await t.close(); });

  it('starts with no link', async () => {
    const r = await alice.get<ShareState>(`/api/notes/${noteA}/share`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ share: null, url: null });
  });

  it('creates an unguessable token and serves the note signed-out, without margin notes', async () => {
    const r = await alice.post<ShareState>(`/api/notes/${noteA}/share`, { withThoughts: false });
    expect(r.status).toBe(200);
    const token = r.body.share!.token;
    expect(token).toMatch(SHARE_TOKEN_RE);
    expect(r.body.url).toBe(`${t.config.publicUrl}/s/${token}`);
    expect(r.body.share).toMatchObject({ noteId: noteA, withThoughts: false });

    const pub = await t.anon.fetch(`/api/public/shares/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get('x-robots-tag')).toContain('noindex');
    expect(pub.headers.get('cache-control')).toBe('no-store');
    const body = (await pub.json()) as PublicShare;
    expect(body.title).toBe('Shared essay');
    expect(body.thoughts).toBeNull();
    expect(body.authorName).toBe('Alice Writer');
    const { title, doc } = docFromYjsState(body.state);
    expect(title).toBe('Shared essay');
    expect(collectTextblocks(doc).map((b) => (b.content ?? []).map((n) => n.text).join(''))).toEqual([
      'The Great Wall is visible from the Moon. Bold claim.',
      'A second paragraph with nothing to say.',
    ]);
  });

  it('toggling "include margin notes" keeps the same link and publishes only open + resolved notes of this note', async () => {
    const before = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    const r = await alice.post<ShareState>(`/api/notes/${noteA}/share`, { withThoughts: true });
    expect(r.body.share!.token).toBe(before);
    expect(r.body.share!.withThoughts).toBe(true);

    const pub = await t.anon.get<PublicShare>(`/api/public/shares/${before}`);
    expect(pub.status).toBe(200);
    const ids = pub.body.thoughts!.map((x) => x.id).sort();
    expect(ids).toEqual([openId, resolvedId].sort());
    expect(ids).not.toContain(dismissedId);
    expect(ids).not.toContain(otherNoteThought);
    for (const th of pub.body.thoughts!) {
      expect(th.noteId).toBe(noteA);
      expect(th.personaId).toBeNull();
      expect(th.personaVersionId).toBeNull();
    }
  });

  it('never leaks other notes, dismissed notes, the email, or deleted text', async () => {
    const token = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    const res = await t.anon.fetch(`/api/public/shares/${token}`);
    const raw = await res.text();
    const decoded = Buffer.from((JSON.parse(raw) as PublicShare).state, 'base64').toString('latin1');
    for (const secret of ['alice-share@example.com', 'Private diary', 'Secret diary', 'OTHER-NOTE-THOUGHT', 'DISMISSED-NOTE-TEXT', noteB, otherNoteThought, 'persona-x', 'pv-x']) {
      expect(raw).not.toContain(secret);
    }
    expect(decoded).not.toContain('DELETED-SECRET');
    // The stored state still holds the deleted item; the clean copy doesn't.
    const stored = t.ctx.db.prepare('SELECT ydoc FROM notes WHERE id = ?').get(noteA) as { ydoc: Uint8Array };
    expect(Buffer.from(cleanDocState(new Uint8Array(stored.ydoc))).toString('latin1')).not.toContain('DELETED-SECRET');
  });

  it('rejects malformed, near-miss and case-changed tokens', async () => {
    const token = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    const flip = (c: string) => (c === 'A' ? 'B' : 'A');
    const nearMiss = token.slice(0, -1) + flip(token.slice(-1));
    const swapped = token.replace(/[a-z]/, (c) => c.toUpperCase());
    const bad = ['short', token.slice(0, 31), `${token}x`, '..%2F..%2Fetc', nearMiss, `${token.slice(0, 31)}*`];
    if (swapped !== token) bad.push(swapped);
    for (const b of bad) {
      const r = await t.anon.get(`/api/public/shares/${b}`);
      expect(r.status, b).toBe(404);
    }
  });

  it('tokens are 192-bit, url-safe and never repeat', () => {
    const seen = new Set<string>();
    const chars = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const tok = newShareToken();
      expect(tok).toMatch(SHARE_TOKEN_RE);
      seen.add(tok);
      for (const ch of tok) chars.add(ch);
    }
    expect(seen.size).toBe(2000);
    // A real random source uses (nearly) the whole 64-symbol alphabet over 64k characters.
    expect(chars.size).toBeGreaterThanOrEqual(60);
  });

  it('another user cannot read, create or revoke a share for someone else’s note', async () => {
    const rows = () => (t.ctx.db.prepare('SELECT COUNT(*) AS n FROM shares WHERE note_id = ?').get(noteA) as { n: number }).n;
    const before = rows();
    expect((await bob.get(`/api/notes/${noteA}/share`)).status).toBe(404);
    expect((await bob.post(`/api/notes/${noteA}/share`, { withThoughts: true })).status).toBe(404);
    expect((await bob.del(`/api/notes/${noteA}/share`)).status).toBe(404);
    expect(rows()).toBe(before);
    // Alice's link still works.
    const token = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    expect((await t.anon.get(`/api/public/shares/${token}`)).status).toBe(200);
  });

  it('signed-out callers cannot manage shares; bad bodies are rejected', async () => {
    expect((await t.anon.get(`/api/notes/${noteA}/share`)).status).toBe(401);
    expect((await t.anon.post(`/api/notes/${noteA}/share`, { withThoughts: true })).status).toBe(401);
    expect((await alice.post(`/api/notes/${noteA}/share`, { withThoughts: 'yes' })).status).toBe(400);
  });

  it('serves only the shared note’s images, and only while the link is live', async () => {
    const token = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const put = (id: string, noteId: string, userId: string) => {
      mkdirSync(join(t.config.dataDir, 'assets', userId), { recursive: true });
      writeFileSync(join(t.config.dataDir, 'assets', userId, id), png);
      t.ctx.db.prepare('INSERT INTO assets (id, user_id, note_id, mime, bytes, sha256, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, userId, noteId, 'image/png', png.length, 'x', `${userId}/${id}`, Date.now());
    };
    put('asset-in-note-a', noteA, alice.userId);
    put('asset-in-note-b', noteB, alice.userId);
    const bobNote = insertNoteRow(t.ctx, bob.userId, { title: 'Bob note' });
    put('asset-of-bob', bobNote, bob.userId);

    const ok = await t.anon.fetch(`/api/assets/asset-in-note-a?share=${token}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('x-robots-tag')).toContain('noindex');
    expect(Buffer.from(await ok.arrayBuffer()).equals(png)).toBe(true);

    expect((await t.anon.fetch(`/api/assets/asset-in-note-b?share=${token}`)).status).toBe(404);
    expect((await t.anon.fetch(`/api/assets/asset-of-bob?share=${token}`)).status).toBe(404);
    expect((await t.anon.fetch(`/api/assets/asset-in-note-a?share=nope`)).status).toBe(404);
    // Without ?share= the request is not ours: it falls through to the signed-in asset route.
    expect((await t.anon.fetch('/api/assets/asset-in-note-a')).status).toBe(401);
  });

  it('revoke kills the link (and its images); sharing again makes a new token', async () => {
    const old = (await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body.share!.token;
    const r = await alice.del(`/api/notes/${noteA}/share`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    expect((await alice.get<ShareState>(`/api/notes/${noteA}/share`)).body).toEqual({ share: null, url: null });
    expect((await t.anon.get(`/api/public/shares/${old}`)).status).toBe(404);
    expect((await t.anon.fetch(`/api/assets/asset-in-note-a?share=${old}`)).status).toBe(404);

    const again = await alice.post<ShareState>(`/api/notes/${noteA}/share`, { withThoughts: false });
    expect(again.body.share!.token).not.toBe(old);
    expect((await t.anon.get(`/api/public/shares/${again.body.share!.token}`)).status).toBe(200);
    expect((await t.anon.get(`/api/public/shares/${old}`)).status).toBe(404);
  });

  it('a deleted note’s link stops working', async () => {
    const id = insertNoteRow(t.ctx, alice.userId, { title: 'Soon gone' });
    const token = (await alice.post<ShareState>(`/api/notes/${id}/share`, {})).body.share!.token;
    expect((await t.anon.get(`/api/public/shares/${token}`)).status).toBe(200);
    t.ctx.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').run(Date.now(), id);
    expect((await t.anon.get(`/api/public/shares/${token}`)).status).toBe(404);
  });
});

// ---------- client export pipeline ----------

const txt = (text: string, marks?: DocNode['marks']): DocNode => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (blockId: string, ...content: DocNode[]): DocNode => ({ type: 'paragraph', attrs: { blockId }, content });

const FIXTURE: DocNode = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, blockId: 'h1' }, content: [txt('Why walls')] },
    p('p1', txt('The Great Wall is visible from the Moon. '), txt('Really', [{ type: 'bold' }]), txt(' and '),
      txt('truly', [{ type: 'italic' }]), txt(' — see '), txt('this', [{ type: 'link', attrs: { href: 'https://example.org/a' } }]),
      txt(' or '), txt('that', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]), txt(', run '), txt('npm test', [{ type: 'code' }]), txt('.')),
    p('p2', txt('Price is 5 * 3 and <img src=x onerror=alert(1)> stays text.'), { type: 'hardBreak' }, txt('Euler: '),
      { type: 'inlineMath', attrs: { latex: 'e^{i\\pi}+1=0' } }),
    { type: 'bulletList', content: [
      { type: 'listItem', content: [p('l1', txt('one')), { type: 'bulletList', content: [{ type: 'listItem', content: [p('l2', txt('nested'))] }] }] },
      { type: 'listItem', content: [p('l3', txt('two'))] },
    ] },
    { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p('o1', txt('third'))] }] },
    { type: 'taskList', content: [
      { type: 'taskItem', attrs: { checked: true }, content: [p('t1', txt('done thing'))] },
      { type: 'taskItem', attrs: { checked: false }, content: [p('t2', txt('open thing'))] },
    ] },
    { type: 'blockquote', content: [p('q1', txt('Quoted line.'))] },
    { type: 'codeBlock', attrs: { language: 'ts', blockId: 'c1' }, content: [txt('const x = `a`;\n```\nlet y = 2;')] },
    { type: 'table', content: [
      { type: 'tableRow', content: [
        { type: 'tableHeader', content: [p('th1', txt('Name'))] },
        { type: 'tableHeader', content: [p('th2', txt('Width | m'))] },
      ] },
      { type: 'tableRow', content: [
        { type: 'tableCell', content: [p('td1', txt('Wall'))] },
        { type: 'tableCell', content: [p('td2', txt('6'))] },
      ] },
    ] },
    { type: 'blockMath', attrs: { latex: '\\int_0^1 x\\,dx' } },
    { type: 'horizontalRule' },
    p('p3', { type: 'image', attrs: { src: '/api/assets/abcdef123456', alt: 'Sketch' } }),
  ],
};

function thought(o: Partial<Thought> & { id: string; quote: string; text: string; svg?: string }): Thought {
  return {
    id: o.id, noteId: 'n', kind: 'question', status: o.status ?? 'open', pinned: false, origin: 'read', quote: o.quote,
    blockId: o.blockId ?? null, occurrence: 0, personaId: null, personaVersionId: null, createdAt: o.createdAt ?? 1, updatedAt: 1,
    messages: [{ id: `${o.id}-m`, thoughtId: o.id, author: 'ai', text: o.text, svg: o.svg ?? null, sources: [], createdAt: 1 }],
  };
}

const THOUGHTS: Thought[] = [
  thought({ id: 't-open', quote: 'The Great Wall is visible from the Moon.', text: 'How wide is the wall, really?', blockId: 'p1' }),
  thought({ id: 't-res', quote: 'Quoted line.', text: 'Who said it?', status: 'resolved', createdAt: 2 }),
  thought({ id: 't-dis', quote: 'two', text: 'DISMISSED-TEXT', status: 'dismissed' }),
  thought({ id: 't-gone', quote: 'A sentence that was rewritten.', text: 'Lost its sentence.' }),
];

describe('Markdown export', () => {
  it('keeps structure in GitHub-flavoured Markdown (just my words)', () => {
    const md = docToMarkdown(FIXTURE, { title: 'Walls & *moons*' });
    expect(md.startsWith('# Walls & \\*moons\\*\n\n## Why walls\n')).toBe(true);
    expect(md).toContain('The Great Wall is visible from the Moon. **Really** and _truly_ — see [this](https://example.org/a) or that, run `npm test`.');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('Price is 5 \\* 3 and \\<img src=x onerror=alert(1)\\> stays text.\\\nEuler: $e^{i\\pi}+1=0$');
    expect(md).toContain('- one\n  - nested\n- two');
    expect(md).toContain('3. third');
    expect(md).toContain('- [x] done thing\n- [ ] open thing');
    expect(md).toContain('> Quoted line.');
    expect(md).toContain('````ts\nconst x = `a`;\n```\nlet y = 2;\n````');
    expect(md).toContain('| Name | Width \\| m |\n| --- | --- |\n| Wall | 6 |');
    expect(md).toContain('$$\n\\int_0^1 x\\,dx\n$$');
    expect(md).toContain('\n---\n');
    expect(md).toContain('![Sketch](/api/assets/abcdef123456)');
    expect(md).not.toContain('[^');
  });

  it('adds margin notes as footnotes right after their sentence (open + resolved only)', () => {
    const md = docToMarkdown(FIXTURE, { title: 'Walls', thoughts: THOUGHTS });
    expect(md).toContain('The Great Wall is visible from the Moon.[^1] **Really**');
    expect(md).toContain('> Quoted line.[^2]');
    expect(md).toContain(`[^1]: **${AI_CALL_NAME}:** How wide is the wall, really?`);
    expect(md).toContain(`[^2]: **${AI_CALL_NAME}:** Who said it?\n\n    _(resolved)_`);
    expect(md).not.toContain('DISMISSED-TEXT');
    expect(md).toContain('Notes on text that has since changed');
    expect(md).toContain('Lost its sentence.');
  });

  it('rewrites image URLs when asked (absolute links for files leaving the app)', () => {
    const md = docToMarkdown(FIXTURE, { title: 'x', imageSrc: (s) => `https://notes.example${s}` });
    expect(md).toContain('![Sketch](https://notes.example/api/assets/abcdef123456)');
  });
});

describe('HTML export', () => {
  it('is a standalone, script-free document with escaped text', () => {
    const html = docToStandaloneHtml(FIXTURE, { title: '<script>alert(1)</script>', thoughts: THOUGHTS, exportedAt: 0 });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<a href="https://example.org/a" rel="noopener noreferrer nofollow">this</a>');
    expect(html).toContain('<h2>Why walls</h2>');
    expect(html).toContain('<thead><tr><th><p>Name</p></th><th><p>Width | m</p></th></tr></thead>');
    expect(html).toContain('<ol start="3">');
    expect(html).toContain('<input type="checkbox" disabled checked');
    expect(html).toContain('<pre><code class="language-ts">const x = `a`;');
    expect(html).toMatch(/<math[^>]*>/);
    expect(html).toContain('<img src="/api/assets/abcdef123456" alt="Sketch">');
    expect(html).toContain('<mark class="anchor">The Great Wall is visible from the Moon.</mark><sup class="fn-ref"><a href="#note-1" id="ref-1">1</a></sup>');
    expect(html).toContain('<li id="note-1">');
    expect(html).toContain('How wide is the wall, really?');
    expect(html).not.toContain('DISMISSED-TEXT');
    expect(html).toContain('@media print');
  });

  it('omits sketches unless a sanitiser is supplied, and uses its output', () => {
    const withSvg = [thought({ id: 's', quote: 'Quoted line.', text: 'Look:', svg: '<svg onload="x()"><g/></svg>' })];
    const plain = docToStandaloneHtml(FIXTURE, { title: 't', thoughts: withSvg });
    expect(plain).not.toContain('<svg');
    expect(plain).toContain('(a sketch)');
    const clean = docToStandaloneHtml(FIXTURE, { title: 't', thoughts: withSvg, sanitizeSvg: () => '<svg><g></g></svg>' });
    expect(clean).toContain('<figure class="sketch"><svg><g></g></svg></figure>');
    expect(clean).not.toContain('onload');
  });

  it('just my words has no notes section', () => {
    const html = docToStandaloneHtml(FIXTURE, { title: 't' });
    expect(html).not.toContain('margin-notes"');
    expect(html).not.toContain('fn-ref"><a');
  });
});

describe('Yjs state -> document', () => {
  it('reads marks, inline nodes and nesting exactly as the editor stored them', () => {
    const state = buildState('My title', [
      { type: 'heading', attrs: { level: 1, blockId: 'h' }, inline: ['Head'] },
      para('a', 'Plain ', { t: 'bold', m: { bold: {} } }, ' and ', { t: 'link', m: { link: { href: 'https://x.org' } } }, { el: 'hardBreak' }, 'after'),
      { type: 'bulletList', children: [{ type: 'listItem', children: [para('li', 'item')] }] },
    ]);
    const { title, doc } = docFromYjsState(Buffer.from(state).toString('base64'));
    expect(title).toBe('My title');
    expect(doc.content![0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    expect(doc.content![1].content).toEqual([
      { type: 'text', text: 'Plain ' },
      { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' and ' },
      { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://x.org' } }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'after' },
    ]);
    expect(docToMarkdown(doc, { title })).toBe('# My title\n\n# Head\n\nPlain **bold** and [link](https://x.org)\\\nafter\n\n- item\n');
  });

  it('splits inline content at quote boundaries across marks', () => {
    const block = p('x', txt('Alpha beta '), txt('gamma delta', [{ type: 'bold' }]), txt(' epsilon.'));
    const doc: DocNode = { type: 'doc', content: [block] };
    const a = anchorThoughts(doc, [thought({ id: 'q', quote: 'beta gamma', text: '?' })]);
    const segs = segmentInline(block, a.byBlock.get(block));
    const covered = segs.filter((s) => s.kind === 'text' && s.anchors.length).map((s) => (s.kind === 'text' ? s.text : ''));
    expect(covered).toEqual(['beta ', 'gamma']);
    const endAt = segs.findIndex((s) => s.kind === 'end');
    expect(segs[endAt - 1]).toMatchObject({ kind: 'text', text: 'gamma', marks: [{ type: 'bold' }] });
  });
});

describe('read-only public rendering', () => {
  it('renders text as text, drops unsafe links, scopes images to the share and shows only visible notes', () => {
    const anchoring = anchorThoughts(FIXTURE, THOUGHTS.filter((x) => x.status !== 'dismissed'));
    const html = renderToStaticMarkup(createElement(DocView, {
      doc: FIXTURE,
      anchoring,
      imageSrc: (s: string) => `${s}?share=TOKEN`,
      renderNotes: (anchors) => anchors.map((a) => createElement('div', { key: a.n, className: 'note' }, a.thought.messages[0].text)),
    }));
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://example.org/a"');
    expect(html).toContain('src="/api/assets/abcdef123456?share=TOKEN"');
    expect(html).toContain('How wide is the wall, really?');
    expect(html).not.toContain('DISMISSED-TEXT');
    expect(html).toContain('class="shr-anchor"');
    expect(html).toContain('<table>');
    expect(html).toContain('type="checkbox"');
  });
});
