// OWNER: S10 note-header. When the AI speaks in this note: reads along, or stays quiet until called.
import type { ReadMode } from '../../../shared/types';
import { HDR, MODE_COPY, MODE_ORDER } from './copy';
import { Menu } from './Menu';
import { Caret, Check } from './icons';

export function ModePicker(p: { value: ReadMode; onChange(mode: ReadMode): void }) {
  const cur = MODE_COPY[p.value] ?? MODE_COPY.auto;
  return (
    <Menu
      testId="mode-picker"
      label={`${HDR.modeLabel}: ${cur.label}`}
      title={cur.description}
      data={{ mode: p.value }}
      menu={(close) => (
        <div className="hdr-list">
          {MODE_ORDER.map((m) => {
            const c = MODE_COPY[m];
            const on = m === p.value;
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                tabIndex={-1}
                className="hdr-item hdr-item-rich"
                data-testid={`mode-option-${m}`}
                onClick={() => {
                  if (!on) p.onChange(m);
                  close();
                }}
              >
                <span className="hdr-item-mark" aria-hidden="true">{on ? <Check /> : null}</span>
                <span className="hdr-item-body">
                  <span className="hdr-item-title">{c.label}</span>
                  <span className="hdr-item-desc">{c.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    >
      <span className="hdr-btn-text">{cur.label}</span>
      <Caret />
    </Menu>
  );
}
