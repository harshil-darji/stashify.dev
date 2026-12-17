// OWNER: S06 editor. Page-width handles: two faint grips at the column's edges. Drag to widen or
// narrow the writing column (both sides move together), arrow keys step by 20px, double-click or
// Home resets. The width is a per-device preference applied as the --column token.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { STORAGE_PREFIX } from '../../../shared/brand';

export const PAGE_WIDTH_MIN = 520;
export const PAGE_WIDTH_MAX = 1120;
export const PAGE_WIDTH_DEFAULT = 680;
const KEY = `${STORAGE_PREFIX}:pageWidth`;

export function clampWidth(w: number): number {
  return Math.round(Math.min(PAGE_WIDTH_MAX, Math.max(PAGE_WIDTH_MIN, w)));
}

export function readPageWidth(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? clampWidth(v) : PAGE_WIDTH_DEFAULT;
  } catch {
    return PAGE_WIDTH_DEFAULT;
  }
}

export function applyPageWidth(w: number, persist = true): void {
  const width = clampWidth(w);
  if (width === PAGE_WIDTH_DEFAULT) document.documentElement.style.removeProperty('--column');
  else document.documentElement.style.setProperty('--column', `${width}px`);
  if (!persist) return;
  try {
    if (width === PAGE_WIDTH_DEFAULT) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(width));
  } catch {
    /* private mode: keep it for this page only */
  }
}

export function PageWidthHandles() {
  const [width, setWidth] = useState<number>(() => readPageWidth());
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; w: number; side: 1 | -1 } | null>(null);

  useEffect(() => {
    applyPageWidth(width, !dragging);
  }, [width, dragging]);

  // Other tabs changing the width.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setWidth(readPageWidth());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const onDown = (side: 1 | -1) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, w: width, side };
    setDragging(true);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setWidth(clampWidth(d.w + (e.clientX - d.x) * 2 * d.side));
  };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
  };
  const onKey = (side: 1 | -1) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 20;
    if (e.key === 'ArrowRight') setWidth((w) => clampWidth(w + step * side));
    else if (e.key === 'ArrowLeft') setWidth((w) => clampWidth(w - step * side));
    else if (e.key === 'Home') setWidth(PAGE_WIDTH_DEFAULT);
    else return;
    e.preventDefault();
  };

  const handle = (side: 1 | -1) => (
    <div
      className={`ed-width-handle ${side === 1 ? 'is-right' : 'is-left'}${dragging ? ' is-dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Page width"
      aria-valuemin={PAGE_WIDTH_MIN}
      aria-valuemax={PAGE_WIDTH_MAX}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      title="Drag to change the page width · double-click to reset"
      tabIndex={0}
      data-testid={side === 1 ? 'page-width-right' : 'page-width-left'}
      onPointerDown={onDown(side)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => setWidth(PAGE_WIDTH_DEFAULT)}
      onKeyDown={onKey(side)}
    >
      <span className="ed-width-grip" aria-hidden="true" />
    </div>
  );

  return (
    <>
      {handle(-1)}
      {handle(1)}
    </>
  );
}
