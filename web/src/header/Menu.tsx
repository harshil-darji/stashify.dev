// OWNER: S10 note-header. A small accessible menu button: aria-haspopup/expanded, arrow-key
// focus among items, Home/End, Escape returns focus to the button, Tab or a click outside closes.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

const ITEM = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';

export interface MenuProps {
  testId: string;
  /** Accessible name of the button. */
  label: string;
  /** Visible button content. */
  children: ReactNode;
  /** Menu body; `close()` closes and returns focus to the button. */
  menu: (close: () => void) => ReactNode;
  align?: 'start' | 'end';
  className?: string;
  buttonClassName?: string;
  title?: string;
  /** Extra data attributes for the button, keys in kebab case: { 'persona-id': x } → data-persona-id
   *  (HTML lowercases attribute names, so a camelCase key would come out as data-personaid). */
  data?: Record<string, string>;
  onOpenChange?(open: boolean): void;
}

export function Menu(p: MenuProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { onOpenChange } = p;

  const setOpenState = useCallback(
    (v: boolean) => {
      setOpen(v);
      onOpenChange?.(v);
    },
    [onOpenChange],
  );

  const close = useCallback(() => {
    setOpenState(false);
    btn.current?.focus();
  }, [setOpenState]);

  // Focus the checked item (or the first) when the menu opens.
  useEffect(() => {
    if (!open) return;
    const items = itemsOf(pop.current);
    const checked = items.find((el) => el.getAttribute('aria-checked') === 'true');
    (checked ?? items[0])?.focus();
  }, [open]);

  // Click outside closes without stealing focus.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || btn.current?.contains(t)) return;
      setOpenState(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, setOpenState]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(pop.current);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(i + 1);
      case 'ArrowUp':
        return go(i < 0 ? items.length - 1 : i - 1);
      case 'Home':
        return go(0);
      case 'End':
        return go(items.length - 1);
      case 'Escape':
        e.preventDefault();
        e.stopPropagation(); // the shell's Esc handler must not also close something else
        return close();
      case 'Tab':
        setOpenState(false);
        return;
      default:
        return;
    }
  };

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setOpenState(true);
    }
  };

  return (
    <div className={`hdr-menu ${p.className ?? ''}`} data-open={open || undefined}>
      <button
        ref={btn}
        type="button"
        className={`hdr-btn ${p.buttonClassName ?? ''}`}
        data-testid={p.testId}
        aria-label={p.label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={p.title}
        onClick={() => setOpenState(!open)}
        onKeyDown={onButtonKey}
        {...prefixData(p.data)}
      >
        {p.children}
      </button>
      {open && (
        <div
          ref={pop}
          id={menuId}
          role="menu"
          aria-label={p.label}
          className={`hdr-pop hdr-pop-${p.align ?? 'start'}`}
          onKeyDown={onKey}
        >
          {p.menu(close)}
        </div>
      )}
    </div>
  );
}

function itemsOf(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(ITEM)].filter((el) => !el.hasAttribute('disabled'));
}

function prefixData(d?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (d) for (const [k, v] of Object.entries(d)) out[`data-${k}`] = v;
  return out;
}
