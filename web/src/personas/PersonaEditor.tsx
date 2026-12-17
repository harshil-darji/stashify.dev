// OWNER: S12 personas. Create / edit form. Saving an edit makes a new version on the server.
import { useId, useState, type FormEvent } from 'react';
import { PERSONA_LIMITS, type Eagerness, type PersonaVersion } from '../../../shared/types';
import type { PersonaInput } from '../../../shared/api';

export const EAGERNESS_OPTIONS: { value: Eagerness; label: string; hint: string }[] = [
  { value: 'reserved', label: 'Reserved', hint: 'Speaks only for clear mistakes.' },
  { value: 'balanced', label: 'Balanced', hint: 'Speaks when something is worth a second look.' },
  { value: 'eager', label: 'Eager', hint: 'Also suggests lines worth exploring.' },
];

const chars = (s: string): number => [...s].length;

export interface PersonaEditorProps {
  /** The version being edited, or null for a new reviewer. */
  initial: PersonaVersion | null;
  heading: string;
  saveLabel: string;
  onSave(input: PersonaInput): Promise<void>;
  onCancel(): void;
}

export function PersonaEditor({ initial, heading, saveLabel, onSave, onCancel }: PersonaEditorProps) {
  const uid = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [tagline, setTagline] = useState(initial?.tagline ?? '');
  const [approach, setApproach] = useState(initial?.approach ?? '');
  const [eagerness, setEagerness] = useState<Eagerness>(initial?.eagerness ?? 'balanced');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const counts = { name: chars(name.trim()), tagline: chars(tagline.trim()), approach: chars(approach.trim()) };
  const over = {
    name: counts.name > PERSONA_LIMITS.name,
    tagline: counts.tagline > PERSONA_LIMITS.tagline,
    approach: counts.approach > PERSONA_LIMITS.approach,
  };
  const valid = counts.name > 0 && !over.name && !over.tagline && !over.approach;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), tagline: tagline.trim(), approach: approach.trim(), eagerness, defaultVoice: initial?.defaultVoice ?? null });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'That did not save. Try again.');
      setSaving(false);
    }
  }

  const counter = (field: keyof typeof counts) => (
    <span id={`${uid}-${field}-count`} className={`set-persona-count${over[field] ? ' is-over' : ''}`}>
      {counts[field]} / {PERSONA_LIMITS[field]}
    </span>
  );

  return (
    <form className="set-persona-editor" onSubmit={submit} aria-labelledby={`${uid}-heading`} noValidate>
      <h3 id={`${uid}-heading`} className="set-persona-subhead">{heading}</h3>

      <div className="set-persona-field">
        <div className="set-persona-labelrow">
          <label htmlFor={`${uid}-name`}>Name</label>
          {counter('name')}
        </div>
        <input
          id={`${uid}-name`}
          data-testid="persona-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-describedby={`${uid}-name-count`}
          aria-invalid={over.name || undefined}
          autoComplete="off"
          autoFocus
          required
        />
      </div>

      <div className="set-persona-field">
        <div className="set-persona-labelrow">
          <label htmlFor={`${uid}-tagline`}>Tagline</label>
          {counter('tagline')}
        </div>
        <input
          id={`${uid}-tagline`}
          data-testid="persona-tagline"
          value={tagline}
          onChange={(e) => setTagline(e.target.value)}
          aria-describedby={`${uid}-tagline-count`}
          aria-invalid={over.tagline || undefined}
          placeholder="One line on what this reviewer is for"
          autoComplete="off"
        />
      </div>

      <div className="set-persona-field">
        <div className="set-persona-labelrow">
          <label htmlFor={`${uid}-approach`}>Approach</label>
          {counter('approach')}
        </div>
        <p id={`${uid}-approach-hint`} className="set-persona-hint">
          How it reads and what it cares about. It always asks rather than writes for you.
        </p>
        <textarea
          id={`${uid}-approach`}
          data-testid="persona-approach"
          value={approach}
          onChange={(e) => setApproach(e.target.value)}
          aria-describedby={`${uid}-approach-hint ${uid}-approach-count`}
          aria-invalid={over.approach || undefined}
          rows={8}
        />
      </div>

      <fieldset className="set-persona-field set-persona-eagerness" data-testid="persona-eagerness">
        <legend>How often it speaks</legend>
        {EAGERNESS_OPTIONS.map((o) => (
          <label key={o.value} className="set-persona-radio">
            <input
              type="radio"
              name={`${uid}-eagerness`}
              value={o.value}
              checked={eagerness === o.value}
              onChange={() => setEagerness(o.value)}
            />
            <span className="set-persona-radio-label">{o.label}</span>
            <span className="set-persona-radio-hint">{o.hint}</span>
          </label>
        ))}
      </fieldset>

      {error && <p className="set-persona-error" role="alert">{error}</p>}

      <div className="set-persona-actions">
        <button type="button" className="set-persona-btn" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="set-persona-btn is-primary" data-testid="persona-save" disabled={!valid || saving}>
          {saving ? 'Saving…' : saveLabel}
        </button>
      </div>
    </form>
  );
}
