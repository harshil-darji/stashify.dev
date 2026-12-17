// OWNER: S18 voice. Bottom-right hint "Hold Alt to speak · double-tap for hands-free" + live
// listening indicator. Only when the note's voice toggle is on and recognition is supported.
// Also hosts the auto-speak watcher (new AI notes read aloud when the user turned that on).
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { dictationStore, isDictationSupported } from './dictation';
import { toggleHandsFree } from './useDictation';
import { useAutoSpeak } from './autoSpeak';
import { stopSpeaking, useSpeaking } from './speak';
import './voice.css';

function altLabel(): string {
  if (typeof navigator === 'undefined') return 'Alt';
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad/i.test(p || navigator.userAgent) ? 'Option' : 'Alt';
}

export function VoiceHint(props: { listening: boolean }) {
  useAutoSpeak();
  const voiceOn = useStore(noteSession, (s) => !!s.meta?.voiceEnabled);
  const chatOpen = useStore(noteSession, (s) => s.chatOpen);
  const speaking = useSpeaking();
  const shift = (chatOpen ? ' is-beside-chat' : '') + (speaking ? ' is-speaking' : '');
  const mode = useStore(dictationStore, (s) => s.mode);
  const interim = useStore(dictationStore, (s) => s.interim);
  const error = useStore(dictationStore, (s) => s.error);

  const stopReading = speaking ? (
    <button type="button" className="voice-stop" onClick={() => stopSpeaking()} data-testid="voice-stop-reading">
      Stop reading
    </button>
  ) : null;

  if (!voiceOn) {
    return stopReading ? <div className={`voice-hint${shift}`} role="status">{stopReading}</div> : null;
  }

  if (!isDictationSupported()) {
    return (
      <div className={`voice-hint is-quiet${shift}`} role="status" data-testid="voice-hint">
        <span className="voice-text">Dictation isn&rsquo;t available in this browser.</span>
        {stopReading}
      </div>
    );
  }

  const key = altLabel();
  const listening = props.listening || mode !== 'off';
  return (
    <div className={`voice-hint${listening ? ' is-listening' : ''}${shift}`} data-testid="voice-hint">
      <button
        type="button"
        className="voice-mic"
        aria-pressed={listening}
        aria-label={listening ? 'Stop dictation' : 'Start hands-free dictation'}
        title={listening ? 'Stop dictation' : 'Start hands-free dictation'}
        onClick={() => toggleHandsFree()}
        data-testid="voice-mic"
      >
        <span className="voice-dot" aria-hidden="true" />
      </button>
      <span className="voice-text" role="status" aria-live="polite">
        {error ? (
          <span className="voice-error">{error}</span>
        ) : listening ? (
          <>
            <span className="voice-label">
              {mode === 'handsfree' ? `Listening · tap ${key} to stop` : 'Listening…'}
            </span>
            {interim ? <span className="voice-interim" data-testid="voice-interim">{interim}</span> : null}
          </>
        ) : (
          <span className="voice-label">Hold {key} to speak · double-tap for hands-free</span>
        )}
      </span>
      {stopReading}
    </div>
  );
}
