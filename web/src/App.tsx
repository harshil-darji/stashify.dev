// OWNER: S19 app-shell. Loads the session, routes pages, mounts global overlays and shortcuts.
import { useEffect } from 'react';
import { navigate, useRoute, type Route } from './lib/router';
import { useStore } from './lib/store';
import { sessionStore } from './state/session';
import { bootSession, watchPrefs, watchSignIn } from './state/boot';
import { dropEarlyShortcuts, holdEarlyShortcuts, installGlobalShortcuts } from './state/shell';
import { PAGES } from '../../shared/api';
import { SignIn } from './pages/SignIn';
import { NotePage } from './pages/NotePage';
import { HomeRedirect } from './pages/HomeRedirect';
import { LibraryPage } from './library/LibraryPage';
import { SharedNotePage } from './share/SharedNotePage';
import { SettingsDialog } from './settings/SettingsDialog';
import { Sidebar } from './sidebar/Sidebar';
import { QuickFind } from './sidebar/QuickFind';
import { Wordmark } from './lib/Wordmark';

let booted: Promise<void> | null = null;

export function App() {
  const route = useRoute();
  const status = useStore(sessionStore, (s) => s.status);

  useEffect(() => {
    booted ??= bootSession();
    const unPrefs = watchPrefs();
    const unSignIn = watchSignIn();
    return () => {
      unPrefs();
      unSignIn();
    };
  }, []);

  const signedIn = status === 'signedIn';
  // Declared before the install effect: on the switch to signed in, this one's cleanup runs
  // first and the held Mod-K (if any) is picked up by installGlobalShortcuts.
  useEffect(() => {
    if (status === 'loading') return holdEarlyShortcuts();
    if (status === 'signedOut') dropEarlyShortcuts();
    return undefined;
  }, [status]);
  useEffect(() => (signedIn ? installGlobalShortcuts() : undefined), [signedIn]);

  // Signed in but sitting on /signin (e.g. an old tab): go home.
  useEffect(() => {
    if (signedIn && route.name === 'signin') navigate(PAGES.home, { replace: true });
  }, [signedIn, route.name]);

  if (route.name === 'share') return <SharedNotePage token={route.token} />;
  if (status === 'loading') return <BootScreen />;
  if (status === 'signedOut' || route.name === 'signin') {
    return <SignIn error={route.name === 'signin' ? route.error : undefined} />;
  }
  return <SignedInShell route={route} />;
}

function SignedInShell({ route }: { route: Route }) {
  const sidebarOpen = useStore(sessionStore, (s) => s.sidebarOpen);
  return (
    <div className="app-shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
      <Sidebar />
      <QuickFind />
      <div className="app-main">
        <Page route={route} />
      </div>
      {route.name === 'settings' && <SettingsDialog section={route.section} />}
    </div>
  );
}

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <HomeRedirect />;
    case 'note':
      return <NotePage noteId={route.noteId} focusThoughtId={route.thoughtId} />;
    case 'library':
      return <LibraryPage />;
    case 'settings':
      // Settings open over the note they were opened from (or the library).
      return route.noteId ? <NotePage noteId={route.noteId} /> : <LibraryPage />;
    default:
      return <NotFound />;
  }
}

function BootScreen() {
  return (
    <div className="app-quiet app-boot" aria-busy="true">
      <Wordmark size={26} />
    </div>
  );
}

function NotFound() {
  return (
    <main className="app-quiet">
      <div className="app-quiet-inner">
        <h1 className="app-quiet-title">Nothing written here</h1>
        <p>This address doesn’t lead to a page.</p>
        <button type="button" className="app-pill" onClick={() => navigate(PAGES.home)}>
          Back to your notes
        </button>
      </div>
    </main>
  );
}
