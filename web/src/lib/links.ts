// Opening links that leave the app. Every external <a> gets EXTERNAL_LINK (new tab, no opener,
// no referrer); code that opens a link itself (the editor, the link popover) calls openExternal.
// What counts as safe lives in shared/url.ts.
import { safeUrl } from '../../../shared/url';

export const EXTERNAL_LINK = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** Open a link in a new tab, if it is safe. Returns false (and opens nothing) when it isn't. */
export function openExternal(raw: unknown): boolean {
  const href = safeUrl(raw);
  if (!href || typeof window === 'undefined') return false;
  if (/^mailto:/i.test(href)) {
    // A mail link hands off to the mail app; a new tab would only be left blank.
    window.location.assign(href);
    return true;
  }
  window.open(href, '_blank', 'noopener,noreferrer');
  return true;
}
