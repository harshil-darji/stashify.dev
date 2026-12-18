// OWNER: S12 personas. A reviewer created in Settings shows up in the note's persona picker,
// and editing it keeps the old version in its history.
import { test, expect, sel } from './fixtures/test';
import { PAGES } from '../shared/api';

test('create a reviewer in Settings, then pick it on a note', async ({ page, signIn, createNote, openNote }) => {
  await signIn();
  const noteId = await createNote({ title: 'Persona check', markdown: 'A short paragraph to review.' });
  const name = `Desk editor ${Date.now() % 100000}`;

  await page.goto(PAGES.settings('reviewers'));
  const section = page.getByTestId('personas-section');
  await expect(section).toBeVisible();
  // Built-ins are listed and read-only.
  await expect(section.getByTestId('persona-row').first()).toBeVisible();

  await page.getByTestId('persona-new').click();
  await page.getByTestId('persona-name').fill(name);
  await page.getByTestId('persona-tagline').fill('Looks for loose ends.');
  await page.getByTestId('persona-approach').fill('Ask about the weakest link in each paragraph.');
  await page.getByTestId('persona-save').click();
  await expect(section.getByTestId('persona-row').filter({ hasText: name })).toBeVisible();

  // The server has it as version 1.
  const list = await page.request.get('/api/personas');
  const created = ((await list.json()) as { personas: { id: string; current: { name: string; version: number } }[] })
    .personas.find((p) => p.current.name === name);
  expect(created?.current.version).toBe(1);

  // Edit makes version 2 and keeps version 1 in the history.
  const row = section.getByTestId('persona-row').filter({ hasText: name });
  await row.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByTestId('persona-tagline').fill('Looks for loose ends, gently.');
  await page.getByTestId('persona-save').click();
  await expect(page.getByRole('status').filter({ hasText: 'version 2' })).toBeVisible();
  await section.getByTestId('persona-row').filter({ hasText: name }).getByRole('button', { name: `History of ${name}` }).click();
  await expect(page.getByTestId('persona-version')).toHaveCount(2);

  // The note's persona picker offers it.
  await openNote(noteId);
  const picker = page.locator(sel.personaPicker);
  await expect(picker).toBeVisible();
  const tag = await picker.evaluate((el) => el.tagName.toLowerCase());
  if (tag === 'select') {
    await expect(picker.locator('option', { hasText: name })).toHaveCount(1);
    await picker.selectOption({ label: name });
  } else {
    await picker.click();
    const option = page.getByRole('menuitemradio', { name }).or(page.getByRole('option', { name }))
      .or(page.getByRole('menuitem', { name })).or(page.getByRole('button', { name })).first();
    await expect(option).toBeVisible();
    await option.click();
  }

  // Picking persists on the note.
  await expect.poll(async () => {
    const r = await page.request.get(`/api/notes/${noteId}`);
    return ((await r.json()) as { note: { personaId: string | null } }).note.personaId;
  }).toBe(created!.id);
});
