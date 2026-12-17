// OWNER: S10 note-header. A quiet on/off pill (aria-pressed). When unavailable it stays
// focusable (aria-disabled) so the reason can be read, on hover, focus and by screen readers.
import { useId, type ReactNode } from 'react';

export function HeaderToggle(p: {
  testId: string;
  label: string;
  icon: ReactNode;
  on: boolean;
  /** Short line shown as a tooltip and read as the description. */
  hint: string;
  /** When set, the toggle is unavailable and this explains why. */
  disabledReason?: string | null;
  onChange(on: boolean): void;
}) {
  const id = useId();
  const disabled = Boolean(p.disabledReason);
  const tip = p.disabledReason || p.hint;
  return (
    <span className="hdr-tipwrap">
      <button
        type="button"
        className="hdr-btn hdr-toggle"
        data-testid={p.testId}
        aria-pressed={disabled ? false : p.on}
        aria-disabled={disabled || undefined}
        aria-describedby={id}
        onClick={() => {
          if (!disabled) p.onChange(!p.on);
        }}
      >
        {p.icon}
        <span className="hdr-btn-text">{p.label}</span>
      </button>
      <span className="hdr-tip" id={id} role="tooltip">
        {tip}
      </span>
    </span>
  );
}
