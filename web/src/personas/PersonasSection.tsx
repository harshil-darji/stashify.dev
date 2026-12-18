// OWNER: S12 personas. Settings section: list built-in + own reviewers, create/edit (new
// version on save), version history with restore, duplicate, archive.
import { useState } from 'react';
import type { Persona } from '../../../shared/types';
import type { PersonaInput } from '../../../shared/api';
import { personasApi } from './personasApi';
import { reloadPersonas, upsertPersona, usePersonasState } from './usePersonas';
import { EAGERNESS_OPTIONS, PersonaEditor } from './PersonaEditor';
import { PersonaHistory } from './PersonaHistory';
import './personas.css';

type View =
  | { kind: 'list' }
  | { kind: 'new' }
  | { kind: 'edit'; id: string }
  | { kind: 'history'; id: string };

const eagernessLabel = (e: string) => EAGERNESS_OPTIONS.find((o) => o.value === e)?.label ?? e;
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function PersonasSection() {
  const state = usePersonasState();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [status, setStatus] = useState<{ text: string; undoArchiveId?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);

  const find = (id: string) => state.all.find((p) => p.id === id) ?? null;
  const builtins = state.active.filter((p) => p.builtin);
  const own = state.active.filter((p) => !p.builtin);
  const archived = state.all.filter((p) => p.archived);

  const toList = (text?: string) => {
    setView({ kind: 'list' });
    if (text) setStatus({ text });
  };

  async function run(fn: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const create = async (input: PersonaInput) => {
    const r = await personasApi.create(input);
    upsertPersona(r.persona);
    toList(`Added ${r.persona.current.name}.`);
  };

  const save = (p: Persona) => async (input: PersonaInput) => {
    const r = await personasApi.update(p.id, input);
    upsertPersona(r.persona);
    const changed = r.persona.current.id !== p.current.id;
    toList(changed ? `Saved ${r.persona.current.name} as version ${r.persona.current.version}.` : 'Nothing changed.');
  };

  const duplicate = (p: Persona) => run(async () => {
    const r = await personasApi.duplicate(p.id);
    upsertPersona(r.persona);
    setStatus({ text: `Made a copy of ${p.current.name}. Rename it and make it yours.` });
    setView({ kind: 'edit', id: r.persona.id });
  }, 'Could not make a copy.');

  const archive = (p: Persona) => run(async () => {
    await personasApi.archive(p.id);
    upsertPersona({ ...p, archived: true });
    setStatus({ text: `Archived ${p.current.name}. Its old margin notes keep their wording.`, undoArchiveId: p.id });
  }, 'Could not archive it.');

  const unarchive = (id: string) => run(async () => {
    const r = await personasApi.unarchive(id);
    upsertPersona(r.persona);
    setStatus({ text: `${r.persona.current.name} is back.` });
  }, 'Could not bring it back.');

  if (view.kind === 'new') {
    return (
      <div className="set-personas">
        <PersonaEditor initial={null} heading="New reviewer" saveLabel="Add reviewer" onSave={create} onCancel={() => toList()} />
      </div>
    );
  }
  if (view.kind === 'edit') {
    const p = find(view.id);
    if (p && !p.builtin) {
      return (
        <div className="set-personas">
          {status && <p className="set-persona-status" role="status">{status.text}</p>}
          <PersonaEditor
            key={p.current.id}
            initial={p.current}
            heading={`Edit ${p.current.name}`}
            saveLabel="Save as new version"
            onSave={save(p)}
            onCancel={() => toList()}
          />
          <p className="set-persona-hint">Saving keeps version {p.current.version} in the history.</p>
        </div>
      );
    }
  }
  if (view.kind === 'history') {
    const p = find(view.id);
    if (p) {
      return (
        <div className="set-personas">
          <PersonaHistory persona={p} onRestored={(np) => upsertPersona(np)} onClose={() => toList()} />
        </div>
      );
    }
  }

  const row = (p: Persona) => (
    <li key={p.id} className={`set-persona-row${p.archived ? ' is-archived' : ''}`} data-testid="persona-row" data-persona-id={p.id}>
      <div className="set-persona-main">
        <div className="set-persona-name">
          <span>{p.current.name}</span>
          {p.builtin && <span className="set-persona-badge">Built-in</span>}
          {!p.builtin && p.current.version > 1 && <span className="set-persona-badge">v{p.current.version}</span>}
        </div>
        {p.current.tagline && <p className="set-persona-tagline">{p.current.tagline}</p>}
        <p className="set-persona-meta">{eagernessLabel(p.current.eagerness)}</p>
      </div>
      <div className="set-persona-rowactions" role="group" aria-label={`Actions for ${p.current.name}`}>
        {!p.builtin && !p.archived && (
          <button type="button" className="set-persona-btn" onClick={() => { setStatus(null); setView({ kind: 'edit', id: p.id }); }} aria-label={`Edit ${p.current.name}`}>
            Edit
          </button>
        )}
        <button type="button" className="set-persona-btn" disabled={busy} onClick={() => duplicate(p)} aria-label={`Duplicate ${p.current.name}`}>
          Duplicate
        </button>
        <button type="button" className="set-persona-btn" onClick={() => setView({ kind: 'history', id: p.id })} aria-label={`History of ${p.current.name}`}>
          History
        </button>
        {!p.builtin && !p.archived && (
          <button type="button" className="set-persona-btn" disabled={busy} onClick={() => archive(p)} aria-label={`Archive ${p.current.name}`}>
            Archive
          </button>
        )}
        {p.archived && (
          <button type="button" className="set-persona-btn" disabled={busy} onClick={() => unarchive(p.id)} aria-label={`Unarchive ${p.current.name}`}>
            Unarchive
          </button>
        )}
      </div>
    </li>
  );

  return (
    <div className="set-personas" data-testid="personas-section">
      <div className="set-persona-head">
        <p className="set-persona-hint">
          A reviewer sets how margin notes read your writing. Built-ins can be copied and adjusted.
        </p>
        <button
          type="button"
          className="set-persona-btn is-primary"
          data-testid="persona-new"
          onClick={() => { setStatus(null); setError(null); setView({ kind: 'new' }); }}
        >
          New reviewer
        </button>
      </div>

      <div className="set-persona-status" role="status" aria-live="polite">
        {status && (
          <>
            <span>{status.text}</span>
            {status.undoArchiveId && (
              <button type="button" className="set-persona-link" disabled={busy} onClick={() => unarchive(status.undoArchiveId!)}>
                Undo
              </button>
            )}
          </>
        )}
      </div>
      {error && <p className="set-persona-error" role="alert">{error}</p>}

      {state.error && !state.loaded && (
        <p className="set-persona-error" role="alert">
          Reviewers could not load.{' '}
          <button type="button" className="set-persona-link" onClick={() => void reloadPersonas()}>Try again</button>
        </p>
      )}
      {!state.loaded && !state.error && <p className="set-persona-hint">Loading…</p>}

      {state.loaded && (
        <>
          <h3 className="set-persona-subhead">Yours</h3>
          {own.length === 0 ? (
            <p className="set-persona-hint">None yet. Make one, or duplicate a built-in below.</p>
          ) : (
            <ul className="set-persona-list" aria-label="Your reviewers">{own.map(row)}</ul>
          )}

          <h3 className="set-persona-subhead">Built-in</h3>
          <ul className="set-persona-list" aria-label="Built-in reviewers">{builtins.map(row)}</ul>

          {archived.length > 0 && (
            <div className="set-persona-archived">
              <button
                type="button"
                className="set-persona-link"
                aria-expanded={showArchived}
                aria-controls="set-persona-archived-list"
                onClick={() => setShowArchived((v) => !v)}
              >
                {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
              </button>
              {showArchived && (
                <ul id="set-persona-archived-list" className="set-persona-list" aria-label="Archived reviewers">
                  {archived.map(row)}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
