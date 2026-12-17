// OWNER: S14 settings-memory. Theme, text size, page width, the AI's lettering and ink.
import { useStore } from '../../lib/store';
import { sessionStore } from '../../state/session';
import { AI_CALL_NAME } from '../../../../shared/brand';
import { INK_COLORS, type AiLettering, type InkColor, type TextSize, type ThemePref } from '../../../../shared/types';
import { Choice, SetRow, findItem } from '../controls';
import { setPref } from '../settingsStore';

const S = 'appearance';
const INK_LABEL: Record<InkColor, string> = {
  graphite: 'Graphite', indigo: 'Indigo', moss: 'Moss', rust: 'Rust', plum: 'Plum', teal: 'Teal', ochre: 'Ochre',
};

export function AppearanceSection() {
  const prefs = useStore(sessionStore, (s) => s.prefs);
  return (
    <>
      <SetRow item={findItem(S, 'theme')} hint="Match system follows your device as it switches between day and night.">
        {(ids) => (
          <Choice<ThemePref>
            ids={ids}
            name="theme"
            value={prefs.theme}
            onChange={(v) => setPref('theme', v)}
            options={[{ value: 'system', label: 'Match system' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]}
          />
        )}
      </SetRow>
      <SetRow item={findItem(S, 'textSize')}>
        {(ids) => (
          <Choice<TextSize>
            ids={ids}
            name="textSize"
            value={prefs.textSize}
            onChange={(v) => setPref('textSize', v)}
            options={[{ value: 'small', label: 'Small' }, { value: 'regular', label: 'Regular' }, { value: 'large', label: 'Large' }]}
          />
        )}
      </SetRow>
      <SetRow item={findItem(S, 'pageWidth')} hint="How wide your writing column is on large screens.">
        {(ids) => (
          <div className="set-range">
            <input
              type="range"
              min={560}
              max={880}
              step={20}
              value={prefs.pageWidth}
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              aria-valuetext={`${prefs.pageWidth} pixels`}
              data-testid="set-pageWidth"
              onChange={(e) => setPref('pageWidth', Number(e.currentTarget.value))}
            />
            <output className="set-range-value" aria-hidden="true">{prefs.pageWidth}px</output>
          </div>
        )}
      </SetRow>
      <SetRow item={findItem(S, 'aiLettering')} stacked>
        {(ids) => (
          <div className="set-stack">
            <Choice<AiLettering>
              ids={ids}
              name="aiLettering"
              value={prefs.aiLettering}
              onChange={(v) => setPref('aiLettering', v)}
              options={[{ value: 'serif', label: 'Serif' }, { value: 'sans', label: 'Sans, italic' }]}
            />
            <p className="set-preview ai-voice" aria-label="Preview of a margin note">
              Is this the strongest example, or just the first one that came to mind?
            </p>
          </div>
        )}
      </SetRow>
      <SetRow item={findItem(S, 'inkColor')} hint={`The colour of ${AI_CALL_NAME}'s words in the margin.`} stacked>
        {(ids) => (
          <div className="set-ink" role="radiogroup" aria-labelledby={ids.labelId} aria-describedby={ids.hintId}>
            {INK_COLORS.map((c) => (
              <label key={c} className={`set-ink-opt${prefs.inkColor === c ? ' is-on' : ''}`}>
                <input
                  type="radio"
                  name="inkColor"
                  value={c}
                  checked={prefs.inkColor === c}
                  onChange={() => setPref('inkColor', c)}
                  data-testid={`set-inkColor-${c}`}
                />
                <span className="set-ink-dot" style={{ background: `var(--ink-${c})` }} aria-hidden="true" />
                <span className="set-ink-name">{INK_LABEL[c]}</span>
              </label>
            ))}
          </div>
        )}
      </SetRow>
    </>
  );
}
