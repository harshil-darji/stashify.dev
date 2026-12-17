// OWNER: S15 library-quickfind. Small accessible menu button (ARIA menu pattern): Enter/Space or
// ↓ opens and focuses the first item, ↑/↓/Home/End move, Esc closes and returns focus.
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
  danger?: boolean;
  hint?: string;
  testId?: string;
}

export function MenuButton(props: {
  label: string;
  items: (MenuItem | 'divider')[];
  children: ReactNode;
  className?: string;
  placement?: 'up' | 'down';
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? []);
  const focusAt = (i: number) => {
    const list = items();
    if (list.length) list[(i + list.length) % list.length].focus();
  };

  useEffect(() => {
    if (!open) return;
    focusAt(0);
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };

  const onMenuKey = (e: ReactKeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusAt(list.length - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
  };

  return (
    <span className={`lib-menu ${props.className ?? ''}`}>
      <button
        ref={btn}
        type="button"
        className="lib-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={props.label}
        data-testid={props.testId}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); }
        }}
      >
        {props.children}
      </button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label={props.label} className={`lib-menu-pop lib-menu-${props.placement ?? 'down'}`} onKeyDown={onMenuKey}>
          {props.items.map((it, i) =>
            it === 'divider' ? (
              <div key={`d${i}`} role="separator" className="lib-menu-sep" />
            ) : (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={it.disabled}
                data-testid={it.testId}
                className={`lib-menu-item${it.danger ? ' is-danger' : ''}`}
                onClick={() => { close(); it.onSelect(); }}
              >
                <span>{it.label}</span>
                {it.hint && <kbd className="lib-menu-hint">{it.hint}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </span>
  );
}
