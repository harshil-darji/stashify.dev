// OWNER: S19 app-shell. Entry: fonts, tokens, early theme, then the app.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/fonts';
import './styles/tokens.css';
import './styles/global.css';
import { APP_NAME } from '../../shared/brand';
import { applyEarlyPrefs } from './state/boot';

document.title = APP_NAME;
applyEarlyPrefs(); // paint in the writer's theme before the network answers

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
