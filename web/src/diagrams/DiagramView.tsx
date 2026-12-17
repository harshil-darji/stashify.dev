// OWNER: S13 diagrams. Frozen export used by S09, S11, S16. Renders sanitised SVG with
// step playback (<g data-step="n" data-caption="…">): back, forward, replay, caption line,
// "See it larger" full-screen view. Respects prefers-reduced-motion.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { sanitizeSvg } from './sanitizeSvg';
import { AUTOPLAY_MS, nextState, prevState, readDiagram, startState, stepStates, tick } from './steps';
import type { DiagramInfo, PlayState } from './steps';
import './diagrams.css';

export interface DiagramViewProps {
  svg: string;
  caption?: string;
  /** Play the steps once when the diagram first comes into view. Default true. */
  autoplay?: boolean;
  /** Extra class on the figure (e.g. for a compact margin layout). */
  className?: string;
}

function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

function prefixFrom(id: string, suffix = ''): string {
  return `dg${id.replace(/[^A-Za-z0-9]/g, '')}${suffix}-`;
}

export function DiagramView(props: DiagramViewProps) {
  const uid = useId();
  const clean = useMemo(() => sanitizeSvg(props.svg, { idPrefix: prefixFrom(uid) }), [props.svg, uid]);
  if (!clean) {
    return (
      <figure className={['dgm', 'dgm-broken', props.className].filter(Boolean).join(' ')} data-testid="diagram">
        <figcaption className="dgm-caption">This sketch couldn’t be shown.</figcaption>
      </figure>
    );
  }
  // A new drawing starts its own playback from scratch.
  return <DiagramPlayer key={clean} {...props} clean={clean} uid={uid} />;
}

function DiagramPlayer(props: DiagramViewProps & { clean: string; uid: string }) {
  const { clean, uid, caption } = props;
  const reduced = useReducedMotion();
  const info = useMemo(() => readDiagram(clean), [clean]);
  const autoplay = props.autoplay !== false && !reduced;
  const [state, setState] = useState<PlayState>(() => startState(info.steps.length, autoplay));
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  const [large, setLarge] = useState(false);
  const figRef = useRef<HTMLElement>(null);
  const largerRef = useRef<HTMLButtonElement>(null);

  // Start playing only once the diagram is on screen.
  useEffect(() => {
    if (seen || !figRef.current) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(figRef.current);
    return () => io.disconnect();
  }, [seen]);

  useEffect(() => {
    if (state.mode !== 'play' || !seen) return;
    const t = setTimeout(() => setState((s) => tick(s, info.steps.length)), AUTOPLAY_MS);
    return () => clearTimeout(t);
  }, [state, seen, info.steps.length]);

  const n = info.steps.length;
  const back = useCallback(() => setState((s) => prevState(s, n)), [n]);
  const forward = useCallback(() => setState((s) => nextState(s, n)), [n]);
  const replay = useCallback(() => setState({ index: 0, mode: reduced ? 'step' : 'play' }), [reduced]);

  const closeLarge = useCallback(() => {
    setLarge(false);
    requestAnimationFrame(() => largerRef.current?.focus());
  }, []);

  const largeHtml = useMemo(
    () => (large ? sanitizeSvg(clean, { idPrefix: prefixFrom(uid, 'L') }) : null),
    [large, clean, uid],
  );

  const shownCaption = currentCaption(info, state, caption);
  const label = accessibleLabel(info, caption);

  return (
    <figure
      ref={figRef}
      className={['dgm', props.className].filter(Boolean).join(' ')}
      data-testid="diagram"
      data-mode={state.mode}
    >
      <Stage html={clean} info={info} state={state} label={label} onBack={back} onForward={forward} />
      <Controls
        info={info}
        state={state}
        caption={shownCaption}
        onBack={back}
        onForward={forward}
        onReplay={replay}
        testIds
        extra={
          <button
            ref={largerRef}
            type="button"
            className="dgm-btn"
            data-testid="diagram-larger"
            aria-label="See it larger"
            title="See it larger"
            onClick={() => setLarge(true)}
          >
            <IconLarger />
          </button>
        }
      />
      {large && largeHtml && typeof document !== 'undefined'
        ? createPortal(
            <LargeView label={label} onClose={closeLarge}>
              <Stage html={largeHtml} info={info} state={state} label={label} onBack={back} onForward={forward} />
              <Controls
                info={info}
                state={state}
                caption={shownCaption}
                onBack={back}
                onForward={forward}
                onReplay={replay}
                testIds={false}
              />
            </LargeView>,
            document.body,
          )
        : null}
    </figure>
  );
}

function currentCaption(info: DiagramInfo, state: PlayState, caption?: string): string {
  if (state.mode === 'all' || info.steps.length === 0) return caption || info.title || '';
  return info.steps[state.index]?.caption || caption || '';
}

function accessibleLabel(info: DiagramInfo, caption?: string): string {
  const head = [info.title, caption].filter(Boolean).join('. ') || 'Diagram';
  if (info.steps.length < 2) return head;
  const steps = info.steps.map((s, i) => `${i + 1}: ${s.caption || 'step'}`).join('; ');
  return `${head}. In ${info.steps.length} steps. ${steps}`;
}

/** The drawing itself. Step visibility is set on the groups before paint. */
function Stage(props: {
  html: string;
  info: DiagramInfo;
  state: PlayState;
  label: string;
  onBack: () => void;
  onForward: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { html, info, state } = props;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const svg = el.querySelector('svg');
    svg?.setAttribute('aria-hidden', 'true');
    const states = stepStates(info, state);
    for (const g of Array.from(el.querySelectorAll('[data-step]'))) {
      const s = states.get(Number(g.getAttribute('data-step')));
      if (s) g.setAttribute('data-dg', s);
    }
  }, [html, info, state]);
  return (
    <div
      ref={ref}
      className="dgm-svg"
      role="img"
      aria-label={props.label}
      // Only sanitised markup reaches this point (sanitizeSvg).
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function Controls(props: {
  info: DiagramInfo;
  state: PlayState;
  caption: string;
  onBack: () => void;
  onForward: () => void;
  onReplay: () => void;
  testIds: boolean;
  extra?: ReactNode;
}) {
  const { info, state, testIds } = props;
  const n = info.steps.length;
  const stepping = n >= 2;
  const tid = (id: string) => (testIds ? id : undefined);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!stepping) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      props.onBack();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      props.onForward();
    }
  };
  return (
    <figcaption className="dgm-bar" onKeyDown={onKeyDown}>
      <span className="dgm-caption" aria-live="polite" data-testid={tid('diagram-caption')}>
        {props.caption}
      </span>
      {stepping && state.mode !== 'all' ? (
        <span className="dgm-count" aria-hidden="true">
          {state.index + 1}/{n}
        </span>
      ) : null}
      <span className="dgm-controls" role="group" aria-label="Diagram steps">
        {stepping ? (
          <>
            <button
              type="button"
              className="dgm-btn"
              data-testid={tid('diagram-prev')}
              aria-label="Back a step"
              title="Back a step (←)"
              disabled={state.mode !== 'all' && state.index === 0}
              onClick={props.onBack}
            >
              <IconBack />
            </button>
            <button
              type="button"
              className="dgm-btn"
              data-testid={tid('diagram-next')}
              aria-label="Next step"
              title="Next step (→)"
              disabled={state.mode === 'all'}
              onClick={props.onForward}
            >
              <IconForward />
            </button>
            <button
              type="button"
              className="dgm-btn"
              data-testid={tid('diagram-replay')}
              aria-label="Play again"
              title="Play again"
              onClick={props.onReplay}
            >
              <IconReplay />
            </button>
          </>
        ) : null}
        {props.extra}
      </span>
    </figcaption>
  );
}

/** Full view: a light overlay, not a modal box. Escape, the close button or the backdrop close it. */
function LargeView(props: { label: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { onClose } = props;

  useEffect(() => {
    closeRef.current?.focus();
    const body = document.body;
    const prev = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      body.style.overflow = prev;
    };
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !panelRef.current) return;
    const focusable = Array.from(
      panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="dgm-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${props.label} (larger view)`}
      data-testid="diagram-full"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dgm-overlay-panel dgm" ref={panelRef}>
        <button
          ref={closeRef}
          type="button"
          className="dgm-btn dgm-close"
          aria-label="Close larger view"
          title="Close (Esc)"
          onClick={onClose}
        >
          <IconClose />
        </button>
        {props.children}
      </div>
    </div>
  );
}

// Small hand-drawn icons (our own markup, never model content).
const iconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};
function IconBack() {
  return (
    <svg {...iconProps}>
      <path d="M15.5 10.2 Q10 9.7 4.6 10" />
      <path d="M8.6 6 Q6.2 8.1 4.5 10 Q6.4 11.9 8.4 14.1" />
    </svg>
  );
}
function IconForward() {
  return (
    <svg {...iconProps}>
      <path d="M4.5 9.8 Q10 10.3 15.4 10" />
      <path d="M11.4 6 Q13.8 8.1 15.5 10 Q13.6 11.9 11.6 14.1" />
    </svg>
  );
}
function IconReplay() {
  return (
    <svg {...iconProps}>
      <path d="M15.2 11.4 Q14.3 15.6 10 15.8 Q5 15.7 4.3 10.4 Q4.6 4.6 10.2 4.3 Q13.3 4.4 14.9 6.9" />
      <path d="M15.3 3.6 Q15.2 5.5 15 7.1 Q13.2 7.2 11.6 7" />
    </svg>
  );
}
function IconLarger() {
  return (
    <svg {...iconProps}>
      <path d="M11.6 4.4 Q13.8 4.5 15.6 4.4 Q15.6 6.3 15.5 8.4" />
      <path d="M8.4 15.6 Q6.2 15.5 4.4 15.6 Q4.4 13.7 4.5 11.6" />
      <path d="M15.3 4.7 L11.3 8.7 M4.7 15.3 L8.7 11.3" />
    </svg>
  );
}
function IconClose() {
  return (
    <svg {...iconProps}>
      <path d="M5.2 5 Q10 10.2 14.8 15 M14.9 5.1 Q10.1 9.8 5.1 14.9" />
    </svg>
  );
}
