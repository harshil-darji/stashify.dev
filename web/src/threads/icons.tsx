// OWNER: S09 threads-ui. Small hand-drawn-ish line icons for thread controls (decorative only;
// every button carries its own aria-label).
type IconName = 'check' | 'reopen' | 'close' | 'pin' | 'more' | 'send' | 'reply' | 'shrink';

const PATHS: Record<IconName, string> = {
  check: 'M4 10.5 L8 14 L16 5.5',
  reopen: 'M5 10a5 5 0 1 0 1.6-3.7 M5 4.5v3h3',
  close: 'M5.5 5.5 L14.5 14.5 M14.5 5.5 L5.5 14.5',
  pin: 'M10 3.5v6.2 M6.5 9.7h7 M7.5 3.5h5 M8 3.5 7.4 9.7 M12 3.5l.6 6.2 M10 9.7V16.5',
  more: 'M5 10h.01 M10 10h.01 M15 10h.01',
  send: 'M4 10h11 M11 6l4 4-4 4',
  reply: 'M8 6 4 10l4 4 M4 10h7.5a4.5 4.5 0 0 1 4.5 4.5',
  shrink: 'M8 3.5v4.5H3.5 M12 16.5V12h4.5 M3.5 3.5 8 8 M16.5 16.5 12 12',
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className={`thread-icon thread-icon--${name}`}
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 2.6 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
