// OWNER: S12 personas. Version history: every saved version, newest first, readable;
// own reviewers can restore an old version (which saves it again as the newest version).
import { useEffect, useId, useState } from 'react';
import type { Persona, PersonaVersion } from '../../../shared/types';
import { personasApi } from './personasApi';
import { EAGERNESS_OPTIONS } from './PersonaEditor';

const dateFmt = (ms: number): string => {
  try {
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(ms).toISOString();
  }
};

const eagernessLabel = (e: string) => EAGERNESS_OPTIONS.find((o) => o.value === e)?.label ?? e;

export interface PersonaHistoryProps {
  persona: Persona;
  onRestored(p: Persona): void;
  onClose(): void;
}

export function PersonaHistory({ persona, onRestored, onClose }: PersonaHistoryProps) {
  const uid = useId();
  const [versions, setVersions] = useState<PersonaVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const editable = !persona.builtin;

  useEffect(() => {
    let live = true;
    setVersions(null);
    personasApi.versions(persona.id)
      .then((r) => { if (live) setVersions(r.versions); })
      .catch(() => { if (live) setError('Could not load the history.'); });
    return () => { live = false; };
  }, [persona.id, persona.current.id]);

  async function restore(v: PersonaVersion) {
    setBusy(v.id);
    setError(null);
    try {
      const r = await personasApi.restore(persona.id, v.id);
      setStatus(`Restored version ${v.version} as version ${r.persona.current.version}.`);
      onRestored(r.persona);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'That did not restore. Try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="set-persona-history" aria-labelledby={`${uid}-h`} data-testid="persona-history">
      <div className="set-persona-history-head">
        <h3 id={`${uid}-h`} className="set-persona-subhead">History of {persona.current.name}</h3>
        <button type="button" className="set-persona-btn" onClick={onClose}>Back</button>
      </div>
      <p className="set-persona-hint">
        Every save is kept. Margin notes remember the version that wrote them.
      </p>
      <p className="set-persona-status" role="status" aria-live="polite">{status}</p>
      {error && <p className="set-persona-error" role="alert">{error}</p>}
      {!versions && !error && <p className="set-persona-hint">Loading…</p>}
      {versions && (
        <ol className="set-persona-versions">
          {versions.map((v) => {
            const isCurrent = v.id === persona.current.id;
            const expanded = open === v.id;
            return (
              <li key={v.id} className="set-persona-version" data-testid="persona-version">
                <div className="set-persona-version-row">
                  <button
                    type="button"
                    className="set-persona-version-toggle"
                    aria-expanded={expanded}
                    aria-controls={`${uid}-${v.id}`}
                    onClick={() => setOpen(expanded ? null : v.id)}
                  >
                    <span className="set-persona-version-num">Version {v.version}</span>
                    <span className="set-persona-version-meta">{v.name} · {dateFmt(v.createdAt)}</span>
                  </button>
                  {isCurrent ? (
                    <span className="set-persona-badge">Current</span>
                  ) : editable ? (
                    <button
                      type="button"
                      className="set-persona-btn"
                      data-testid="persona-restore"
                      disabled={busy !== null}
                      onClick={() => restore(v)}
                      aria-label={`Restore version ${v.version}`}
                    >
                      {busy === v.id ? 'Restoring…' : 'Restore'}
                    </button>
                  ) : null}
                </div>
                {expanded && (
                  <dl id={`${uid}-${v.id}`} className="set-persona-version-body">
                    <dt>Tagline</dt>
                    <dd>{v.tagline || '—'}</dd>
                    <dt>How often it speaks</dt>
                    <dd>{eagernessLabel(v.eagerness)}</dd>
                    <dt>Approach</dt>
                    <dd className="set-persona-approach">{v.approach || '—'}</dd>
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
