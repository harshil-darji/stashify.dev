// OWNER: S19 app-shell. The app's wordmark (APP_NAME in Literata italic) and its mark: an ochre
// ink dot with a small pen flick, as if the margin note had just been touched down.
// Other slices (sign-in, sidebar, share page) import these instead of drawing their own.
import { APP_NAME } from '../../../shared/brand';

export function LogoMark({ size = 14, title }: { size?: number; title?: string }) {
  return (
    <svg
      className="app-wordmark-mark"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <circle cx="6.2" cy="10" r="3.6" fill="currentColor" />
      <path
        d="M8.9 7.4 C 10.4 5.6, 11.9 4.1, 13.8 2.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Wordmark({ size = 20, href }: { size?: number; href?: string }) {
  const body = (
    <>
      <span className="app-wordmark-name" style={{ fontSize: size }}>
        {APP_NAME}
      </span>
      <LogoMark size={Math.round(size * 0.55)} />
    </>
  );
  return href ? (
    <a className="app-wordmark" href={href} aria-label={APP_NAME}>
      {body}
    </a>
  ) : (
    <span className="app-wordmark" aria-label={APP_NAME} role="img">
      {body}
    </span>
  );
}
