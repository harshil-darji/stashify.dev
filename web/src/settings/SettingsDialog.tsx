// OWNER: S14 settings-memory. Settings dialog with left nav + search over all settings.
// Sections come from ./sections/index.ts. Every change applies live and saves in the background.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useRoute, navigate } from '../lib/router';
import { useStore } from '../lib/store';
import { PAGES } from '../../../shared/api';
import { SETTINGS_SECTIONS, type SettingsSection } from './sections/index';
import { SettingsSearchContext, matchesQuery } from './search';
import { flushPrefs, loadMemories, loadSettings, setNotice, settingsStore } from './settingsStore';
import './settings.css';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function sectionHit(s: SettingsSection, q: string): boolean {
  return matchesQuery(q, s.label, s.keywords);
}

function itemHit(s: SettingsSection, q: string, memoryTexts: string[]): boolean {
  if (s.items?.some((i) => matchesQuery(q, i.label, i.keywords))) return true;
  if (s.id === 'about-you') return memoryTexts.some((t) => matchesQuery(q, t));
  return false;
}

export function SettingsDialog(props: { section: string; onClose?: () => void }) {
  const route = useRoute();
  const fromNote = route.name === 'settings' ? route.noteId : undefined;
  const notice = useStore(settingsStore, (s) => s.notice);
  const loadError = useStore(settingsStore, (s) => s.loadError);
  const memories = useStore(settingsStore, (s) => s.memories);
  const [query, setQuery] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const active = SETTINGS_SECTIONS.find((s) => s.id === props.section) ?? SETTINGS_SECTIONS[0];
  const q = query.trim();
  const memoryTexts = useMemo(() => (memories ?? []).map((m) => m.text), [memories]);
  const matches = useMemo(
    () => (q ? SETTINGS_SECTIONS.filter((s) => sectionHit(s, q) || itemHit(s, q, memoryTexts)) : []),
    [q, memoryTexts],
  );

  useEffect(() => {
    void loadSettings();
    loadMemories().catch(() => { /* the About you section shows its own error */ });
    setNotice(null);
    searchRef.current?.focus({ preventScroll: true });
    return () => { void flushPrefs(); };
  }, []);

  useEffect(() => { bodyRef.current?.scrollTo?.({ top: 0 }); }, [active.id, q]);

  const close = () => {
    void flushPrefs();
    if (props.onClose) { props.onClose(); return; }
    navigate(fromNote ? PAGES.note(fromNote) : PAGES.home);
  };

  const go = (id: string) => {
    setQuery('');
    navigate(PAGES.settings(id) + (fromNote ? `?from=${encodeURIComponent(fromNote)}` : ''), { replace: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      if (query) { setQuery(''); searchRef.current?.focus(); } else close();
      return;
    }
    if (e.key === 'Tab' && panelRef.current) {
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => !n.hasAttribute('hidden'));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };

  const onNavKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = q ? matches : SETTINGS_SECTIONS;
    const i = list.findIndex((s) => s.id === (document.activeElement as HTMLElement | null)?.dataset.section);
    if (i === -1) return;
    e.preventDefault();
    const next = list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length];
    panelRef.current?.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus();
  };

  const navList = q ? matches : SETTINGS_SECTIONS;
  const shown = q ? matches : [active];

  return (
    <div className="set-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div
        ref={panelRef}
        className="set-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="set-title"
        data-testid="settings-dialog"
        onKeyDown={onKeyDown}
      >
        <aside className="set-side">
          <h1 id="set-title" className="set-title">Settings</h1>
          <div className="set-search">
            <input
              ref={searchRef}
              type="search"
              className="set-input"
              placeholder="Search settings"
              aria-label="Search settings"
              aria-controls="set-body"
              value={query}
              data-testid="settings-search"
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </div>
          <nav aria-label="Settings sections" onKeyDown={onNavKey}>
            <ul className="set-nav">
              {navList.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`set-nav-item${!q && s.id === active.id ? ' is-active' : ''}`}
                    aria-current={!q && s.id === active.id ? 'page' : undefined}
                    data-section={s.id}
                    data-testid={`settings-nav-${s.id}`}
                    onClick={() => go(s.id)}
                  >
                    {s.label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <div className="set-main">
          <button type="button" className="set-close" onClick={close} aria-label="Close settings" data-testid="settings-close">
            <span aria-hidden="true">×</span>
          </button>
          <div id="set-body" ref={bodyRef} className="set-body">
            <p className="set-sr" role="status" aria-live="polite">
              {q ? (matches.length ? `${matches.length} ${matches.length === 1 ? 'section matches' : 'sections match'}` : 'No settings match') : ''}
            </p>
            {loadError && (
              <div className="set-error" role="alert">
                Settings could not load. <button type="button" className="set-link" onClick={() => void loadSettings()}>Try again</button>
              </div>
            )}
            {q && matches.length === 0 && (
              <p className="set-muted set-empty" data-testid="settings-no-results">
                Nothing matches “{q}”. Try a word like theme, voice, key or memory.
              </p>
            )}
            {shown.map((s) => (
              <section
                key={s.id}
                className="set-section"
                aria-labelledby={`set-h-${s.id}`}
                data-testid={`settings-section-${s.id}`}
              >
                <h2 id={`set-h-${s.id}`} className="set-h">{s.label}</h2>
                <SettingsSearchContext.Provider value={{ query: q, sectionHit: !q || sectionHit(s, q) }}>
                  <s.Component />
                </SettingsSearchContext.Provider>
              </section>
            ))}
          </div>
          {notice && <p className="set-notice" role="status" data-testid="settings-notice">{notice}</p>}
        </div>
      </div>
    </div>
  );
}
