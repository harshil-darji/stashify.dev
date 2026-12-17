// OWNER: S14 settings-memory. How the AI reads: default mode, pace, placement, web, workspace.
import { useStore } from '../../lib/store';
import { sessionStore } from '../../state/session';
import { AI_CALL_NAME } from '../../../../shared/brand';
import type { Pace, Placement, ReadMode } from '../../../../shared/types';
import { Choice, SectionIntro, SetRow, Toggle, findItem } from '../controls';
import { setPref } from '../settingsStore';

const S = 'customize';

export function ReadingSection() {
  const prefs = useStore(sessionStore, (s) => s.prefs);
  return (
    <>
      <SectionIntro>How {AI_CALL_NAME} reads along. Each note can still change its own mode from the header.</SectionIntro>
      <SetRow
        item={findItem(S, 'defaultMode')}
        hint={prefs.defaultMode === 'auto'
          ? `${AI_CALL_NAME} reads when you pause and only speaks up when a sentence deserves a second look.`
          : `${AI_CALL_NAME} stays quiet until you select text and ask, or write "${AI_CALL_NAME}, …" in the note.`}
      >
        {(ids) => (
          <Choice<ReadMode>
            ids={ids}
            name="defaultMode"
            value={prefs.defaultMode}
            onChange={(v) => setPref('defaultMode', v)}
            options={[{ value: 'auto', label: 'Reads along' }, { value: 'ask', label: 'Only when asked' }]}
          />
        )}
      </SetRow>
      <SetRow item={findItem(S, 'pace')} hint="How long a pause before a read. Slow waits about twice as long.">
        {(ids) => (
          <Choice<Pace>
            ids={ids}
            name="pace"
            value={prefs.pace}
            onChange={(v) => setPref('pace', v)}
            options={[{ value: 'regular', label: 'Regular' }, { value: 'slow', label: 'Slow' }]}
          />
        )}
      </SetRow>
      <SetRow
        item={findItem(S, 'placement')}
        hint="On narrow screens notes always sit under their sentence."
      >
        {(ids) => (
          <Choice<Placement>
            ids={ids}
            name="placement"
            value={prefs.placement}
            onChange={(v) => setPref('placement', v)}
            options={[
              { value: 'both', label: 'Both margins', hint: 'Notes fill the left margin first, then the right.' },
              { value: 'right', label: 'Right margin', hint: 'Every note in the right margin.' },
              { value: 'marks', label: 'Small marks', hint: 'A small ring after the sentence; open it to read.' },
            ]}
          />
        )}
      </SetRow>
      <SetRow item={findItem(S, 'webDefault')} hint="You can switch it per note from the header.">
        {(ids) => <Toggle ids={ids} checked={prefs.webDefault} onChange={(v) => setPref('webDefault', v)} testId="set-webDefault" />}
      </SetRow>
      <SetRow item={findItem(S, 'workspaceSearch')} hint="Chat may quote short parts of your other notes when they help.">
        {(ids) => <Toggle ids={ids} checked={prefs.workspaceSearch} onChange={(v) => setPref('workspaceSearch', v)} testId="set-workspaceSearch" />}
      </SetRow>
    </>
  );
}
