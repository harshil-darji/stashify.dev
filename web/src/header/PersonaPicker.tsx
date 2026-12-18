// OWNER: S10 note-header. Which reviewer reads this note. Built-ins and the writer's own (S12).
import { navigate } from '../lib/router';
import { usePersonas } from '../personas/usePersonas';
import { PAGES } from '../../../shared/api';
import type { Persona } from '../../../shared/types';
import { HDR } from './copy';
import { Menu } from './Menu';
import { Caret, Check } from './icons';

/** The persona shown for a note: its own, else the first built-in (the server's default). */
export function currentPersona(personas: Persona[], personaId: string | null): Persona | null {
  const live = personas.filter((x) => !x.archived);
  return live.find((x) => x.id === personaId) ?? live.find((x) => x.builtin) ?? live[0] ?? null;
}

export function PersonaPicker(p: { noteId: string; value: string | null; onChange(id: string): void }) {
  const { personas, loading } = usePersonas();
  const live = personas.filter((x) => !x.archived);
  const cur = currentPersona(live, p.value);
  const name = cur?.current.name ?? HDR.personaFallback;

  return (
    <Menu
      testId="persona-picker"
      label={`${HDR.personaLabel}: ${name}`}
      title={cur?.current.tagline}
      data={{ 'persona-id': cur?.id ?? '' }}
      menu={(close) => (
        <div className="hdr-list">
          {loading && live.length === 0 && <p className="hdr-empty">…</p>}
          {live.map((x) => {
            const on = x.id === cur?.id;
            return (
              <button
                key={x.id}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                tabIndex={-1}
                className="hdr-item hdr-item-rich"
                data-testid={`persona-option-${x.id}`}
                onClick={() => {
                  if (!on || p.value !== x.id) p.onChange(x.id);
                  close();
                }}
              >
                <span className="hdr-item-mark" aria-hidden="true">{on ? <Check /> : null}</span>
                <span className="hdr-item-body">
                  <span className="hdr-item-title">{x.current.name}</span>
                  {x.current.tagline && <span className="hdr-item-desc">{x.current.tagline}</span>}
                </span>
              </button>
            );
          })}
          <div className="hdr-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="hdr-item hdr-item-quiet"
            onClick={() => {
              close();
              navigate(`${PAGES.settings('reviewers')}?from=${encodeURIComponent(p.noteId)}`);
            }}
          >
            <span className="hdr-item-mark" aria-hidden="true" />
            {HDR.personaManage}
          </button>
        </div>
      )}
    >
      <span className="hdr-btn-text">{name}</span>
      <Caret />
    </Menu>
  );
}
