// OWNER: S14 settings-memory. Reading voice, speed, auto-speak, and a short sample.
import { useEffect, useState } from 'react';
import { useStore } from '../../lib/store';
import { sessionStore } from '../../state/session';
import { api } from '../../lib/api';
import { speakText, stopSpeaking } from '../../voice/speak';
import { AI_CALL_NAME } from '../../../../shared/brand';
import { SectionIntro, SetRow, Toggle, findItem } from '../controls';
import { setPref } from '../settingsStore';

const S = 'voice';

function browserVoices(): string[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    return window.speechSynthesis.getVoices().map((v) => v.name).filter(Boolean);
  } catch {
    return [];
  }
}

export function VoiceSection() {
  const prefs = useStore(sessionStore, (s) => s.prefs);
  const [serverVoices, setServerVoices] = useState<string[]>([]);
  const [deviceVoices, setDeviceVoices] = useState<string[]>(browserVoices);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    let alive = true;
    api.speakStatus()
      .then((s) => { if (alive && s.available) setServerVoices(s.voices); })
      .catch(() => { /* device voices still work */ });
    const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
    const onVoices = () => setDeviceVoices(browserVoices());
    synth?.addEventListener?.('voiceschanged', onVoices);
    return () => { alive = false; synth?.removeEventListener?.('voiceschanged', onVoices); };
  }, []);

  const known = new Set([...serverVoices, ...deviceVoices]);
  const missing = prefs.voiceName && !known.has(prefs.voiceName) ? prefs.voiceName : null;

  const sample = async () => {
    if (playing) { stopSpeaking(); setPlaying(false); return; }
    setPlaying(true);
    try {
      await speakText('Here is how a margin note sounds. What would a reader need to believe first?');
    } finally {
      setPlaying(false);
    }
  };

  return (
    <>
      <SectionIntro>Used when you choose Read aloud, and for new notes when Voice is on in a note.</SectionIntro>
      <SetRow item={findItem(S, 'voiceName')}>
        {(ids) => (
          <select
            className="set-select"
            aria-labelledby={ids.labelId}
            value={prefs.voiceName ?? ''}
            data-testid="set-voiceName"
            onChange={(e) => setPref('voiceName', e.currentTarget.value || null)}
          >
            <option value="">Default</option>
            {serverVoices.length > 0 && (
              <optgroup label={`${AI_CALL_NAME} voices`}>
                {serverVoices.map((v) => <option key={`s-${v}`} value={v}>{v}</option>)}
              </optgroup>
            )}
            {deviceVoices.length > 0 && (
              <optgroup label="This device">
                {deviceVoices.filter((v) => !serverVoices.includes(v)).map((v) => <option key={`d-${v}`} value={v}>{v}</option>)}
              </optgroup>
            )}
            {missing && <option value={missing}>{missing} (not on this device)</option>}
          </select>
        )}
      </SetRow>
      <SetRow item={findItem(S, 'voiceSpeed')}>
        {(ids) => (
          <div className="set-range">
            <input
              type="range"
              min={0.75}
              max={1.5}
              step={0.05}
              value={prefs.voiceSpeed}
              aria-labelledby={ids.labelId}
              aria-valuetext={`${prefs.voiceSpeed.toFixed(2)} times`}
              data-testid="set-voiceSpeed"
              onChange={(e) => setPref('voiceSpeed', Math.round(Number(e.currentTarget.value) * 100) / 100)}
            />
            <output className="set-range-value" aria-hidden="true">{prefs.voiceSpeed.toFixed(2)}×</output>
          </div>
        )}
      </SetRow>
      <SetRow item={findItem(S, 'autoSpeak')} hint="Only in notes where Voice is switched on.">
        {(ids) => <Toggle ids={ids} checked={prefs.autoSpeak} onChange={(v) => setPref('autoSpeak', v)} testId="set-autoSpeak" />}
      </SetRow>
      <div className="set-actions">
        <button type="button" className="set-btn" onClick={sample}>{playing ? 'Stop' : 'Play a sample'}</button>
      </div>
    </>
  );
}
