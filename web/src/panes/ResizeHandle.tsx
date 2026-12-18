// A grip on a pane's edge: drag to resize, arrow keys step 16px (Shift 64px), Home or a
// double-click resets. `grows` says which way the pane gets wider when the pointer moves.
import { useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore } from '../lib/store';
import { PANES, clampPane, paneStore, setPaneWidth, type Pane } from './paneWidths';
import './panes.css';

export function ResizeHandle(props: { pane: Pane; grows: 'left' | 'right'; className?: string; style?: CSSProperties }) {
  const { pane, grows } = props;
  const width = useStore(paneStore, (s) => s[pane]);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const dir = grows === 'right' ? 1 : -1;
  const spec = PANES[pane];

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, w: width };
    setDragging(true);
    document.documentElement.classList.add('is-resizing-pane');
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setPaneWidth(pane, clampPane(pane, d.w + (e.clientX - d.x) * dir), false);
  };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    document.documentElement.classList.remove('is-resizing-pane');
    setPaneWidth(pane, paneStore.get()[pane]);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = width + step * dir;
    else if (e.key === 'ArrowLeft') next = width - step * dir;
    else if (e.key === 'Home') next = spec.def;
    if (next === null) return;
    e.preventDefault();
    setPaneWidth(pane, clampPane(pane, next));
  };

  return (
    <div
      className={`pane-handle pane-handle--${grows === 'right' ? 'end' : 'start'}${dragging ? ' is-dragging' : ''}${props.className ? ` ${props.className}` : ''}`}
      style={props.style}
      role="separator"
      aria-orientation="vertical"
      aria-label={spec.label}
      aria-valuemin={spec.min}
      aria-valuemax={spec.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      data-testid={`resize-${pane}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => setPaneWidth(pane, spec.def)}
      onKeyDown={onKey}
    />
  );
}
