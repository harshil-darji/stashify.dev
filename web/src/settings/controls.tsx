// OWNER: S14 settings-memory. Small accessible building blocks for settings rows.
import { useId, type ReactNode } from 'react';
import { matchesQuery, useSettingsSearch } from './search';
import { SECTION_ITEMS, type SettingItem } from './items';

export function findItem(sectionId: string, itemId: string): SettingItem {
  const item = SECTION_ITEMS[sectionId]?.find((i) => i.id === itemId);
  if (!item) throw new Error(`Unknown setting ${sectionId}/${itemId}`);
  return item;
}

export interface RowIds { labelId: string; hintId: string | undefined }

/** One setting. Hidden while a search is active and neither it nor its section matches. */
export function SetRow(props: {
  item: SettingItem;
  /** Shown label; defaults to item.label. */
  label?: string;
  hint?: ReactNode;
  stacked?: boolean;
  children: (ids: RowIds) => ReactNode;
}) {
  const { query, sectionHit } = useSettingsSearch();
  const base = useId();
  const labelId = `${base}-label`;
  const hintId = props.hint ? `${base}-hint` : undefined;
  if (query && !sectionHit && !matchesQuery(query, props.item.label, props.item.keywords)) return null;
  return (
    <div className={`set-row${props.stacked ? ' is-stacked' : ''}`} data-setting={props.item.id} id={`setting-${props.item.id}`}>
      <div className="set-row-text">
        <div className="set-row-label" id={labelId}>{props.label ?? props.item.label}</div>
        {props.hint && <div className="set-row-hint" id={hintId}>{props.hint}</div>}
      </div>
      <div className="set-row-control">{props.children({ labelId, hintId })}</div>
    </div>
  );
}

export interface Option<T extends string> { value: T; label: string; hint?: string }

/** Pill-shaped radio group built on native radios (arrow keys work for free). */
export function Choice<T extends string>(props: {
  ids: RowIds;
  name: string;
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="set-choice" role="radiogroup" aria-labelledby={props.ids.labelId} aria-describedby={props.ids.hintId}>
      {props.options.map((o) => (
        <label key={o.value} className={`set-choice-opt${o.value === props.value ? ' is-on' : ''}`} title={o.hint}>
          <input
            type="radio"
            name={props.name}
            value={o.value}
            checked={o.value === props.value}
            onChange={() => props.onChange(o.value)}
            data-testid={`set-${props.name}-${o.value}`}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

export function Toggle(props: { ids: RowIds; checked: boolean; onChange: (v: boolean) => void; testId?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      className="set-switch"
      aria-checked={props.checked}
      aria-labelledby={props.ids.labelId}
      aria-describedby={props.ids.hintId}
      disabled={props.disabled}
      data-testid={props.testId}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="set-switch-knob" aria-hidden="true" />
    </button>
  );
}

/** A short section intro, also hidden when a search filters rows out. */
export function SectionIntro(props: { children: ReactNode }) {
  const { query, sectionHit } = useSettingsSearch();
  if (query && !sectionHit) return null;
  return <p className="set-intro">{props.children}</p>;
}
