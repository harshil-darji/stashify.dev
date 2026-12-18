// Settings › AI: which AI answers (the owner's command-line tool, own key or the server's), and
// each person's own API key.
import { useStore } from '../../lib/store';
import { settingsStore } from '../settingsStore';
import { AiEngineRow } from './AiEngineRow';
import { OwnKeyRow } from './ProfileSection';

export function AiSection() {
  const data = useStore(settingsStore, (s) => s.data);
  if (!data) return <p className="set-muted">Loading…</p>;
  return (
    <>
      <AiEngineRow />
      <OwnKeyRow />
    </>
  );
}
