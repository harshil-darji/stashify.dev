// OWNER: S19 app-shell. Entry: fonts, tokens, early theme, then the app.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/fonts';
import './styles/tokens.css';
import './styles/global.css';
import { APP_NAME } from '../../shared/brand';
import { applyEarlyPrefs } from './state/boot';
import { holdEarlyShortcuts } from './state/shell';
import { installPaneWidths } from './panes/paneWidths';

document.title = APP_NAME;
applyEarlyPrefs(); // paint in the writer's theme before the network answers
holdEarlyShortcuts(); // a Mod-K pressed before the session loads opens quick find once it has
installPaneWidths(); // the sidebar, chat and margin widths this device was left at

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
