// OWNER: S14 settings-memory. "About you": every item the AI reads about the writer, in full,
// editable and deletable. Chat adds items only after an explicit "remember …", marked as such.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from '../../lib/store';
import { api, ApiError } from '../../lib/api';
import { AI_CALL_NAME } from '../../../../shared/brand';
import type { Memory } from '../../../../shared/types';
import { MEMORY_MAX_CHARS } from '../../../../server/memory/limits';
import { SectionIntro, findItem } from '../controls';
import { matchesQuery, useSettingsSearch } from '../search';
import { loadMemories, settingsStore } from '../settingsStore';

const UNDO_MS = 5000;

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'That did not save. Check your connection and try again.');
const isSubmitKey = (e: KeyboardEvent) => e.key === 'Enter' && (e.metaKey || e.ctrlKey);

function Counter({ length }: { length: number }) {
  if (length < MEMORY_MAX_CHARS * 0.8) return null;
  const over = length > MEMORY_MAX_CHARS;
  return <span className={`set-count${over ? ' is-over' : ''}`}>{length} / {MEMORY_MAX_CHARS}</span>;
}

export function AboutYouSection() {
  const memories = useStore(settingsStore, (s) => s.memories);
  const { query, sectionHit } = useSettingsSearch();
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [removed, setRemoved] = useState<Memory | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const removedRef = useRef<Memory | null>(null);

  useEffect(() => {
    loadMemories().catch((e) => setLoadErr(errText(e)));
  }, []);

  const commitDelete = async (m: Memory) => {
    try {
      await api.deleteMemory(m.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        setErr(errText(e));
        const list = settingsStore.get().memories ?? [];
        if (!list.some((x) => x.id === m.id)) settingsStore.patch({ memories: [...list, m].sort((a, b) => a.createdAt - b.createdAt) });
      }
    }
  };

  // Leaving the section finishes a pending delete (its undo is gone with it).
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (removedRef.current) void commitDelete(removedRef.current);
  }, []);

  const add = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    if (text.length > MEMORY_MAX_CHARS) { setErr(`Keep it under ${MEMORY_MAX_CHARS} characters.`); return; }
    setBusy(true); setErr(null);
    try {
      const { item } = await api.addMemory(text);
      const list = settingsStore.get().memories ?? [];
      if (!list.some((m) => m.id === item.id)) settingsStore.patch({ memories: [...list, item] });
      setDraft('');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const text = editing.text.trim();
    if (!text) { setErr('An empty item can be deleted instead.'); return; }
    if (text.length > MEMORY_MAX_CHARS) { setErr(`Keep it under ${MEMORY_MAX_CHARS} characters.`); return; }
    setErr(null);
    try {
      const { item } = await api.patchMemory(editing.id, text);
      settingsStore.patch({ memories: (settingsStore.get().memories ?? []).map((m) => (m.id === item.id ? item : m)) });
      setEditing(null);
    } catch (e) {
      setErr(errText(e));
    }
  };

  const remove = (m: Memory) => {
    if (timer.current) clearTimeout(timer.current);
    if (removedRef.current) void commitDelete(removedRef.current);
    settingsStore.patch({ memories: (settingsStore.get().memories ?? []).filter((x) => x.id !== m.id) });
    removedRef.current = m;
    setRemoved(m);
    timer.current = setTimeout(() => {
      const target = removedRef.current;
      removedRef.current = null;
      setRemoved(null);
      if (target) void commitDelete(target);
    }, UNDO_MS);
  };

  const undo = () => {
    const m = removedRef.current;
    if (!m) return;
    if (timer.current) clearTimeout(timer.current);
    removedRef.current = null;
    setRemoved(null);
    const list = settingsStore.get().memories ?? [];
    settingsStore.patch({ memories: [...list, m].sort((a, b) => a.createdAt - b.createdAt) });
  };

  const item = findItem('about-you', 'memory');
  const filtering = Boolean(query) && !sectionHit && !matchesQuery(query, item.label, item.keywords);
  const shown = (memories ?? []).filter((m) => !filtering || matchesQuery(query, m.text));
  if (filtering && shown.length === 0) return null;

  return (
    <div className="set-memory" data-testid="memory-section" data-setting="memory">
      <SectionIntro>
        {AI_CALL_NAME} reads these lines before every margin note and chat reply, so it can ask better questions.
        It only adds to this list when you ask it to remember something in chat, and it tells you when it does.
      </SectionIntro>

      {loadErr && <p className="set-error" role="alert">{loadErr}</p>}
      {memories === null && !loadErr && <p className="set-muted">Loading…</p>}
      {memories !== null && memories.length === 0 && !removed && (
        <p className="set-muted" data-testid="memory-empty">
          Nothing here yet. A line or two helps: what you teach or study, what you are working on, how you like feedback.
        </p>
      )}

      <ul className="set-memory-list" aria-label={item.label}>
        {shown.map((m) => (
          <li key={m.id} className="set-memory-item" data-testid="memory-item">
            {editing?.id === m.id ? (
              <div className="set-memory-edit">
                <textarea
                  className="set-textarea"
                  aria-label="Edit this item"
                  value={editing.text}
                  autoFocus
                  rows={Math.min(6, Math.max(2, Math.ceil(editing.text.length / 60)))}
                  data-testid="memory-edit-input"
                  onChange={(e) => setEditing({ id: m.id, text: e.currentTarget.value })}
                  onKeyDown={(e) => {
                    if (isSubmitKey(e)) { e.preventDefault(); void saveEdit(); }
                    if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); setErr(null); }
                  }}
                />
                <div className="set-memory-tools">
                  <Counter length={editing.text.trim().length} />
                  <button type="button" className="set-btn" onClick={() => { setEditing(null); setErr(null); }}>Cancel</button>
                  <button type="button" className="set-btn is-primary" onClick={saveEdit} data-testid="memory-save">Save</button>
                </div>
              </div>
            ) : (
              <>
                <p className="set-memory-text" data-testid="memory-text">{m.text}</p>
                <div className="set-memory-meta">
                  {m.source === 'chat' && <span className="set-tag">Saved from chat</span>}
                  <button type="button" className="set-link" onClick={() => { setEditing({ id: m.id, text: m.text }); setErr(null); }} data-testid="memory-edit" aria-label={`Edit: ${m.text.slice(0, 60)}`}>Edit</button>
                  <button type="button" className="set-link is-danger" onClick={() => remove(m)} data-testid="memory-delete" aria-label={`Delete: ${m.text.slice(0, 60)}`}>Delete</button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>

      {removed && (
        <div className="set-undo" role="status">
          <span>Removed.</span>
          <button type="button" className="set-link" onClick={undo} data-testid="memory-undo">Undo</button>
        </div>
      )}

      {!filtering && (
        <form className="set-memory-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label className="set-row-label" htmlFor="set-memory-new">Add something</label>
          <textarea
            id="set-memory-new"
            className="set-textarea"
            rows={2}
            placeholder="For example: I teach 9th grade biology and write lesson plans here."
            value={draft}
            data-testid="memory-input"
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => { if (isSubmitKey(e)) { e.preventDefault(); void add(); } }}
          />
          <div className="set-memory-tools">
            <Counter length={draft.trim().length} />
            <button type="submit" className="set-btn is-primary" disabled={busy || !draft.trim()} data-testid="memory-add">Add</button>
          </div>
        </form>
      )}
      {err && <p className="set-error" role="alert">{err}</p>}
    </div>
  );
}
