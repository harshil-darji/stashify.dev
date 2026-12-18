// @vitest-environment jsdom
// OWNER: S12 personas. Settings section + usePersonas against an in-memory fake of the API.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PersonasSection } from '../../web/src/personas/PersonasSection';
import { resetPersonasStore, usePersonas } from '../../web/src/personas/usePersonas';
import type { Persona, PersonaVersion } from '../../shared/types';

// ---- a tiny fake of the persona API (mirrors server semantics) ----
interface Rec { persona: Omit<Persona, 'current'>; versions: PersonaVersion[] }
let db: Map<string, Rec>;
let calls: { method: string; path: string; body: any }[];
let seq = 0;

const current = (r: Rec): Persona => ({ ...r.persona, current: r.versions[r.versions.length - 1] });
function addVersion(r: Rec, f: Partial<PersonaVersion>) {
  seq += 1;
  r.versions.push({
    id: `v-${seq}`, personaId: r.persona.id, version: r.versions.length + 1,
    name: f.name ?? '', tagline: f.tagline ?? '', approach: f.approach ?? '', eagerness: f.eagerness ?? 'balanced',
    defaultVoice: f.defaultVoice ?? null, createdAt: 1_700_000_000_000 + seq,
  });
}
function seed() {
  db = new Map();
  for (const [id, name] of [['builtin-close-reader', 'Close reader'], ['builtin-skeptic', 'Skeptic']]) {
    const r: Rec = { persona: { id, ownerId: null, builtin: true, archived: false }, versions: [] };
    addVersion(r, { name, tagline: `${name} tagline`, approach: `${name} approach` });
    db.set(id, r);
  }
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), 'http://x');
  const method = (init.method ?? 'GET').toUpperCase();
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: url.pathname + url.search, body });
  const parts = url.pathname.split('/').filter(Boolean); // api personas :id action
  if (parts[1] === 'persona-versions') {
    for (const r of db.values()) { const v = r.versions.find((x) => x.id === parts[2]); if (v) return json(200, { version: v }); }
    return json(404, { error: 'not_found', message: 'Not found' });
  }
  if (parts[1] !== 'personas') return json(404, { error: 'not_found', message: 'Not found' });
  if (parts.length === 2 && method === 'GET') {
    const all = [...db.values()].map(current).filter((p) => url.searchParams.get('archived') === '1' || !p.archived);
    return json(200, { personas: all });
  }
  if (parts.length === 2 && method === 'POST') {
    seq += 1;
    const r: Rec = { persona: { id: `p-${seq}`, ownerId: 'me', builtin: false, archived: false }, versions: [] };
    addVersion(r, body);
    db.set(r.persona.id, r);
    return json(201, { persona: current(r) });
  }
  const r = db.get(parts[2]);
  if (!r) return json(404, { error: 'not_found', message: 'Not found' });
  const action = parts[3];
  if (!action && method === 'PUT') { if (r.persona.builtin) return json(404, {}); addVersion(r, body); return json(200, { persona: current(r) }); }
  if (!action && method === 'DELETE') { r.persona.archived = true; return json(200, { ok: true }); }
  if (action === 'unarchive') { r.persona.archived = false; return json(200, { persona: current(r) }); }
  if (action === 'versions') return json(200, { versions: [...r.versions].reverse() });
  if (action === 'restore') {
    const old = r.versions.find((v) => v.id === body.versionId)!;
    addVersion(r, old);
    return json(200, { persona: current(r) });
  }
  if (action === 'duplicate') {
    seq += 1;
    const c: Rec = { persona: { id: `p-${seq}`, ownerId: 'me', builtin: false, archived: false }, versions: [] };
    const cur = current(r).current;
    addVersion(c, { ...cur, name: `${cur.name} (copy)` });
    db.set(c.persona.id, c);
    return json(201, { persona: current(c) });
  }
  return json(404, { error: 'not_found', message: 'Not found' });
}

/** A second consumer, standing in for the note header's persona picker. */
function Picker() {
  const { personas, loading } = usePersonas();
  if (loading) return <p>loading</p>;
  return (
    <select aria-label="Picker">
      {personas.map((p) => <option key={p.id} value={p.id}>{p.current.name}</option>)}
    </select>
  );
}

beforeEach(() => {
  seed();
  calls = [];
  resetPersonasStore();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rowFor = async (name: string) => {
  const rows = await screen.findAllByTestId('persona-row');
  const row = rows.find((r) => within(r).queryByText(name, { selector: '.set-persona-name span' }));
  if (!row) throw new Error(`no row for ${name}`);
  return row;
};

describe('PersonasSection', () => {
  it('lists built-ins read-only (duplicate and history only)', async () => {
    render(<PersonasSection />);
    const row = await rowFor('Close reader');
    expect(within(row).getByText('Built-in')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /^Edit\b/ })).toBeNull();
    expect(within(row).queryByRole('button', { name: /Archive/ })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Duplicate Close reader' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'History of Close reader' })).toBeTruthy();
    expect(screen.getByText(/None yet/)).toBeTruthy();
  });

  it('creates a reviewer, and the shared store updates every picker', async () => {
    const user = userEvent.setup();
    render(<><PersonasSection /><Picker /></>);
    await rowFor('Close reader');
    await user.click(screen.getByTestId('persona-new'));
    await user.type(screen.getByLabelText('Name'), 'Desk editor');
    await user.type(screen.getByLabelText('Tagline'), 'Finds loose ends');
    await user.type(screen.getByLabelText('Approach'), 'Ask about the weakest link.');
    await user.click(screen.getByLabelText(/Eager/));
    await user.click(screen.getByTestId('persona-save'));

    await rowFor('Desk editor');
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/personas');
    expect(post?.body).toMatchObject({ name: 'Desk editor', tagline: 'Finds loose ends', approach: 'Ask about the weakest link.', eagerness: 'eager' });
    expect(screen.getByRole('status').textContent).toMatch(/Added Desk editor/);
    const picker = screen.getByLabelText('Picker');
    expect(within(picker).getByText('Desk editor')).toBeTruthy();
  });

  it('enforces limits in the form: counter turns red and save is disabled', async () => {
    const user = userEvent.setup();
    render(<PersonasSection />);
    await rowFor('Close reader');
    await user.click(screen.getByTestId('persona-new'));
    const save = screen.getByTestId('persona-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true); // empty name
    const name = screen.getByLabelText('Name');
    await user.click(name);
    await user.paste('n'.repeat(61));
    expect(screen.getByText('61 / 60').className).toMatch(/is-over/);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(save.disabled).toBe(true);
    await user.keyboard('{Backspace}');
    expect(screen.getByText('60 / 60')).toBeTruthy();
    expect(save.disabled).toBe(false);
    expect(screen.getByText('0 / 4000')).toBeTruthy();
  });

  it('editing saves a new version; history shows both and restore adds a third', async () => {
    const user = userEvent.setup();
    render(<PersonasSection />);
    await rowFor('Close reader');
    await user.click(screen.getByTestId('persona-new'));
    await user.type(screen.getByLabelText('Name'), 'Draft one');
    await user.click(screen.getByTestId('persona-save'));
    const row = await rowFor('Draft one');

    await user.click(within(row).getByRole('button', { name: 'Edit Draft one' }));
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Draft two');
    await user.click(screen.getByTestId('persona-save'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved Draft two as version 2/));
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.body.name).toBe('Draft two');

    await user.click(within(await rowFor('Draft two')).getByRole('button', { name: 'History of Draft two' }));
    const items = await screen.findAllByTestId('persona-version');
    expect(items.map((li) => within(li).getByText(/^Version \d$/).textContent)).toEqual(['Version 2', 'Version 1']);
    expect(within(items[0]).getByText('Current')).toBeTruthy();

    // Old versions stay readable.
    await user.click(within(items[1]).getByRole('button', { name: /Version 1/ }));
    expect(within(items[1]).getByText('Approach')).toBeTruthy();

    await user.click(within(items[1]).getByRole('button', { name: 'Restore version 1' }));
    await waitFor(() => expect(screen.getAllByTestId('persona-version')).toHaveLength(3));
    expect(screen.getByText(/Restored version 1 as version 3/)).toBeTruthy();
    const restore = calls.find((c) => c.path.endsWith('/restore'));
    expect(restore?.body.versionId).toBe(db.get(restore!.path.split('/')[3])!.versions[0].id);
  });

  it('built-in history is readable but has no restore button', async () => {
    const user = userEvent.setup();
    render(<PersonasSection />);
    await user.click(within(await rowFor('Skeptic')).getByRole('button', { name: 'History of Skeptic' }));
    await screen.findAllByTestId('persona-version');
    expect(screen.queryByTestId('persona-restore')).toBeNull();
  });

  it('duplicating a built-in opens the copy in the editor', async () => {
    const user = userEvent.setup();
    render(<PersonasSection />);
    await user.click(within(await rowFor('Skeptic')).getByRole('button', { name: 'Duplicate Skeptic' }));
    const name = (await screen.findByLabelText('Name')) as HTMLInputElement;
    expect(name.value).toBe('Skeptic (copy)');
    expect((screen.getByLabelText('Approach') as HTMLTextAreaElement).value).toBe('Skeptic approach');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/personas/builtin-skeptic/duplicate')).toBe(true);
  });

  it('archive hides it from the list and pickers, with undo', async () => {
    const user = userEvent.setup();
    render(<><PersonasSection /><Picker /></>);
    await rowFor('Close reader');
    await user.click(screen.getByTestId('persona-new'));
    await user.type(screen.getByLabelText('Name'), 'Short lived');
    await user.click(screen.getByTestId('persona-save'));
    await user.click(within(await rowFor('Short lived')).getByRole('button', { name: 'Archive Short lived' }));

    await waitFor(() => expect(within(screen.getByLabelText('Picker')).queryByText('Short lived')).toBeNull());
    expect(screen.queryByRole('list', { name: 'Your reviewers' })).toBeNull();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Show archived (1)' }));
    expect(within(screen.getByRole('list', { name: 'Archived reviewers' })).getByText('Short lived')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(within(screen.getByLabelText('Picker')).getByText('Short lived')).toBeTruthy());
    expect(calls.some((c) => c.path.endsWith('/unarchive'))).toBe(true);
  });

  it('shows a calm retry when the list fails to load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'server_error', message: 'Something went wrong on our side.' })));
    render(<PersonasSection />);
    expect(await screen.findByText(/Reviewers could not load/)).toBeTruthy();
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    await act(async () => { screen.getByRole('button', { name: 'Try again' }).click(); });
    await rowFor('Close reader');
  });
});
