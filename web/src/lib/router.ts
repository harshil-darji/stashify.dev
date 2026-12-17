// OWNER: S19 app-shell (planner contract, frozen exports). Tiny history-API router.
import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'signin'; error?: string }
  | { name: 'note'; noteId: string; thoughtId?: string }
  | { name: 'library' }
  | { name: 'settings'; section: string; noteId?: string }
  | { name: 'share'; token: string }
  | { name: 'notfound' };

export function parseRoute(pathname: string, search = ''): Route {
  const q = new URLSearchParams(search);
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'home' };
  if (parts[0] === 'signin') return { name: 'signin', error: q.get('error') ?? undefined };
  if (parts[0] === 'n' && parts[1]) return { name: 'note', noteId: parts[1], thoughtId: q.get('t') ?? undefined };
  if (parts[0] === 'library') return { name: 'library' };
  if (parts[0] === 'settings') return { name: 'settings', section: parts[1] ?? 'customize', noteId: q.get('from') ?? undefined };
  if (parts[0] === 's' && parts[1]) return { name: 'share', token: parts[1] };
  return { name: 'notfound' };
}

const subs = new Set<() => void>();
let current = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    current = window.location.pathname + window.location.search;
    subs.forEach((f) => f());
  });
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  current = window.location.pathname + window.location.search;
  subs.forEach((f) => f());
}

export function useLocation(): string {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => current,
    () => current,
  );
}

export function useRoute(): Route {
  const loc = useLocation();
  const i = loc.indexOf('?');
  return parseRoute(i === -1 ? loc : loc.slice(0, i), i === -1 ? '' : loc.slice(i));
}
