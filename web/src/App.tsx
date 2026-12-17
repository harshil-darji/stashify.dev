// OWNER: S19 app-shell. Loads the session, routes pages, mounts global overlays.
import { useEffect } from 'react';
import { useRoute } from './lib/router';
import { useStore } from './lib/store';
import { sessionStore } from './state/session';
import { api } from './lib/api';
import { SignIn } from './pages/SignIn';
import { NotePage } from './pages/NotePage';
import { HomeRedirect } from './pages/HomeRedirect';
import { LibraryPage } from './library/LibraryPage';
import { SharedNotePage } from './share/SharedNotePage';
import { SettingsDialog } from './settings/SettingsDialog';
import { Sidebar } from './sidebar/Sidebar';
import { QuickFind } from './sidebar/QuickFind';

export function App() {
  const route = useRoute();
  const status = useStore(sessionStore, (s) => s.status);

  useEffect(() => {
    api.me().then((me) => {
      sessionStore.patch({ status: me.user ? 'signedIn' : 'signedOut', user: me.user, providers: me.providers });
    }).catch(() => sessionStore.patch({ status: 'signedOut' }));
  }, []);

  if (route.name === 'share') return <SharedNotePage token={route.token} />;
  if (status === 'loading') return null;
  if (status === 'signedOut' || route.name === 'signin') return <SignIn error={route.name === 'signin' ? route.error : undefined} />;

  return (
    <>
      <Sidebar />
      <QuickFind />
      {route.name === 'home' && <HomeRedirect />}
      {route.name === 'note' && <NotePage noteId={route.noteId} focusThoughtId={route.thoughtId} />}
      {route.name === 'library' && <LibraryPage />}
      {route.name === 'settings' && <SettingsDialog section={route.section} />}
    </>
  );
}
