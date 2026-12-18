// @vitest-environment jsdom
// Resolve all / Dismiss all: which threads they clear, the one Undo toast, and rollback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../web/src/threads/toast', () => ({ showToast: vi.fn(() => 1) }));
vi.mock('../../web/src/lib/api', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../web/src/lib/api')>();
  return { ...m, api: { ...m.api, setThoughtsStatus: vi.fn() } };
});

import { api } from '../../web/src/lib/api';
import { showToast } from '../../web/src/threads/toast';
import { clearMargin, clearableThoughts } from '../../web/src/threads/actions';
import { initialNoteSession, noteSession } from '../../web/src/state/noteSession';
import type { Thought, ThoughtStatus } from '../../shared/types';

const bulk = vi.mocked(api.setThoughtsStatus);
const toast = vi.mocked(showToast);

function thought(id: string, p: Partial<Thought> = {}): Thought {
  return {
    id, noteId: 'n1', kind: 'question', status: 'open', pinned: false, origin: 'read', quote: `quote ${id}`,
    blockId: null, occurrence: 0, personaId: null, personaVersionId: null, createdAt: 1, updatedAt: 1, messages: [],
    ...p,
  };
}

const statuses = () => Object.fromEntries(noteSession.get().thoughts.map((t) => [t.id, t.status]));
const echo = (ids: string[], status: ThoughtStatus) => ({
  thoughts: noteSession.get().thoughts.filter((t) => ids.includes(t.id)).map((t) => ({ ...t, status, updatedAt: 2 })),
});

beforeEach(() => {
  noteSession.set({
    ...initialNoteSession,
    noteId: 'n1',
    thoughts: [
      thought('a'),
      thought('b'),
      thought('pinned', { pinned: true }),
      thought('settled', { status: 'resolved' }),
      thought('gone', { status: 'dismissed' }),
      thought('elsewhere', { noteId: 'n2' }),
    ],
    activeThoughtId: 'a',
  });
  bulk.mockImplementation(async (_n, b) => echo(b.ids, b.status));
});
afterEach(() => {
  bulk.mockReset();
  toast.mockReset();
});

describe('clearableThoughts', () => {
  it("picks this note's open threads and leaves pinned ones", () => {
    expect(clearableThoughts(noteSession.get().thoughts, 'n1').map((t) => t.id)).toEqual(['a', 'b']);
  });
});

describe('clearMargin', () => {
  it('dismisses the open, unpinned threads in one request and closes the open card', async () => {
    const n = await clearMargin('n1', 'dismissed');
    expect(n).toBe(2);
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(bulk).toHaveBeenCalledWith('n1', { ids: ['a', 'b'], status: 'dismissed' });
    expect(statuses()).toEqual({ a: 'dismissed', b: 'dismissed', pinned: 'open', settled: 'resolved', gone: 'dismissed', elsewhere: 'open' });
    expect(noteSession.get().activeThoughtId).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Dismissed 2 notes.', actionLabel: 'Undo' }));
  });

  it('resolves with its own words, and Undo puts them back to open', async () => {
    const onUndo = vi.fn();
    await clearMargin('n1', 'resolved', { onUndo });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Settled 2 notes.' }));
    expect(statuses()).toMatchObject({ a: 'resolved', b: 'resolved' });

    toast.mock.calls[0][0].onAction?.();
    expect(statuses()).toMatchObject({ a: 'open', b: 'open', settled: 'resolved' });
    await vi.waitFor(() => expect(onUndo).toHaveBeenCalled());
    expect(bulk).toHaveBeenLastCalledWith('n1', { ids: ['a', 'b'], status: 'open' });
  });

  it('Undo leaves a thread alone if something newer moved it', async () => {
    await clearMargin('n1', 'dismissed');
    noteSession.set((s) => ({ ...s, thoughts: s.thoughts.map((t) => (t.id === 'b' ? { ...t, status: 'resolved' as const } : t)) }));
    toast.mock.calls[0][0].onAction?.();
    expect(statuses()).toMatchObject({ a: 'open', b: 'resolved' });
  });

  it('rolls back when the save fails, with no Undo toast', async () => {
    bulk.mockRejectedValueOnce(new Error('offline'));
    expect(await clearMargin('n1', 'dismissed')).toBe(0);
    expect(statuses()).toMatchObject({ a: 'open', b: 'open' });
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].actionLabel).toBeUndefined();
  });

  it('does nothing when the margin is already clear', async () => {
    noteSession.set((s) => ({ ...s, thoughts: s.thoughts.filter((t) => t.status !== 'open' || t.pinned || t.noteId !== 'n1') }));
    expect(await clearMargin('n1', 'resolved')).toBe(0);
    expect(bulk).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('uses a custom message when given one', async () => {
    await clearMargin('n1', 'dismissed', { message: 'Cleared 2 notes. Quiet until you ask.' });
    expect(toast.mock.calls[0][0].message).toBe('Cleared 2 notes. Quiet until you ask.');
  });
});
