// OWNER: S10 note-header. Tiny stroke icons (currentColor, decorative: aria-hidden).
const base = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

export const Caret = () => (
  <svg {...base} width={12} height={12} className="hdr-caret">
    <path d="M4 6.5 8 10l4-3.5" />
  </svg>
);

export const Check = () => (
  <svg {...base} width={14} height={14}>
    <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
  </svg>
);

export const Pen = () => (
  <svg {...base}>
    <path d="M10.5 3 13 5.5 6 12.5H3.5V10z" />
    <path d="M9 4.5 11.5 7" />
  </svg>
);

export const Voice = () => (
  <svg {...base}>
    <path d="M3 6.5v3M5.5 4.5v7M8 2.5v11M10.5 5v6M13 7v2" />
  </svg>
);

export const Globe = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.5 8h11M8 2.25c1.8 1.7 2.6 3.6 2.6 5.75S9.8 12.05 8 13.75M8 2.25C6.2 3.95 5.4 5.85 5.4 8s.8 4.05 2.6 5.75" />
  </svg>
);

export const ShareIcon = () => (
  <svg {...base}>
    <path d="M8 10V2.5M5.25 5 8 2.25 10.75 5M3.5 8.5v4.25h9V8.5" />
  </svg>
);

export const Dots = () => (
  <svg {...base} strokeWidth={2.2}>
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
  </svg>
);

export const Steer = () => (
  <svg {...base}>
    <path d="M3 12.5c2.5-.5 4-2 5-4.5s2.5-4 5-4.5" />
    <path d="M10.5 3.25 13 4l-.75 2.5" />
  </svg>
);

export const Close = () => (
  <svg {...base} width={12} height={12}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

/** A stack of margin notes with a tick: clear the margin. */
export const ClearAll = () => (
  <svg {...base}>
    <path d="M2.5 4h7M2.5 7.5h7M2.5 11h4" />
    <path d="M9 11.2 10.8 13 14 9.2" />
  </svg>
);
