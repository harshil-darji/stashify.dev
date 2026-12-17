// OWNER: S14 settings-memory. Shortcuts and a few pointers.
import { AI_CALL_NAME, APP_NAME } from '../../../../shared/brand';
import { SetRow, findItem } from '../controls';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl';

const SHORTCUTS: [string[], string][] = [
  [[MOD, 'K'], 'Find or start a note'],
  [[MOD, 'J'], 'Open or close chat'],
  [[MOD, '\\'], 'Show or hide the sidebar'],
  [[MOD, ','], 'Settings'],
  [[MOD, 'Enter'], `Ask ${AI_CALL_NAME} about the selected text`],
  [['/'], 'Insert a heading, list, table, maths and more'],
  [['Alt'], 'Hold to dictate; tap twice for hands-free'],
  [['Esc'], 'Close whatever is on top'],
];

export function HelpSection() {
  return (
    <>
      <SetRow item={findItem('help', 'shortcuts')} stacked>
        {(ids) => (
          <table className="set-keys" aria-labelledby={ids.labelId}>
            <tbody>
              {SHORTCUTS.map(([keys, what]) => (
                <tr key={what}>
                  <td>{keys.map((k, i) => <span key={k}>{i > 0 && ' '}<kbd>{k}</kbd></span>)}</td>
                  <td>{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </SetRow>
      <SetRow item={findItem('help', 'howto')} stacked>
        {() => (
          <ul className="set-tips">
            <li>{AI_CALL_NAME} reads when you pause. When it has nothing useful to add, it says nothing.</li>
            <li>Write “{AI_CALL_NAME}, …” in a sentence to ask a question right in the note.</li>
            <li>Choose “Only when asked” in the note header when you want quiet.</li>
            <li>Reply to a margin note to talk it through; resolve it when you are done.</li>
            <li>{APP_NAME} saves on this device first, so you can keep writing offline.</li>
          </ul>
        )}
      </SetRow>
    </>
  );
}
