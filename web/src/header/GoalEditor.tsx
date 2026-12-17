// OWNER: S10 note-header. The per-note goal ("Steer this note…"). An inline field that grows
// with its text. Saves while you type (debounced), on Enter and on blur; Esc puts the saved
// goal back. While focused, a few example goals sit under it; clicking one uses it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GOAL_EXAMPLES, GOAL_MAX, HDR } from './copy';
import { Close, Steer } from './icons';

const SAVE_DELAY_MS = 700;

export function GoalEditor(p: { noteId: string; value: string; onSave(goal: string): void }) {
  const [draft, setDraft] = useState(p.value);
  const [focused, setFocused] = useState(false);
  const [announce, setAnnounce] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSent = useRef(p.value);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const saveRef = useRef(p.onSave);
  saveRef.current = p.onSave;
  const hintId = useId();
  const examplesId = useId();

  // Follow the stored goal when it changes elsewhere, unless the writer is mid-edit.
  useEffect(() => {
    lastSent.current = p.value;
    if (!focused) setDraft(p.value);
  }, [p.value, focused]);

  const commit = useCallback((text: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const goal = text.trim().slice(0, GOAL_MAX);
    if (goal === lastSent.current.trim()) return;
    lastSent.current = goal;
    saveRef.current(goal);
    setAnnounce(HDR.goalSaved);
  }, []);

  // Never lose a pending edit when the note changes or the header unmounts.
  useEffect(() => {
    return () => {
      if (timer.current) commit(draftRef.current);
    };
  }, [p.noteId, commit]);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft, focused]);

  const change = (text: string) => {
    setDraft(text);
    setAnnounce('');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(text), SAVE_DELAY_MS);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      commit(draft);
      setFocused(false);
      field.current?.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      draftRef.current = lastSent.current; // the blur below must not save the abandoned edit
      setDraft(lastSent.current);
      setFocused(false);
      field.current?.blur();
    }
  };

  const pickExample = (text: string) => {
    setDraft(text);
    commit(text);
    field.current?.focus();
  };

  return (
    <div
      className="hdr-goal"
      data-focused={focused || undefined}
      data-empty={!draft.trim() || undefined}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.target !== field.current) {
          e.stopPropagation();
          field.current?.focus();
        }
      }}
    >
      <span className="hdr-goal-icon" aria-hidden="true">
        <Steer />
      </span>
      <textarea
        ref={field}
        rows={1}
        className="hdr-goal-field"
        data-testid="goal"
        aria-label={HDR.goalLabel}
        aria-describedby={focused ? `${hintId} ${examplesId}` : undefined}
        placeholder={HDR.goalPlaceholder}
        maxLength={GOAL_MAX}
        spellCheck
        value={draft}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => commit(draftRef.current)}
      />
      {draft.trim() && (
        <button
          type="button"
          className="hdr-goal-clear"
          aria-label={HDR.goalClear}
          title={HDR.goalClear}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDraft('');
            commit('');
          }}
        >
          <Close />
        </button>
      )}
      {focused && (
        <div className="hdr-pop hdr-pop-start hdr-goal-pop" id={examplesId}>
          <p className="hdr-pop-title">{HDR.goalExamplesTitle}</p>
          <ul className="hdr-goal-examples">
            {GOAL_EXAMPLES.map((ex) => (
              <li key={ex}>
                <button
                  type="button"
                  className="hdr-goal-example"
                  data-testid="goal-example"
                  // Keep focus in the field so blur doesn't close the list before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickExample(ex)}
                >
                  {ex}
                </button>
              </li>
            ))}
          </ul>
          <p className="hdr-pop-hint" id={hintId}>
            {HDR.goalHint}
          </p>
        </div>
      )}
      <span className="hdr-sr" role="status" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}
