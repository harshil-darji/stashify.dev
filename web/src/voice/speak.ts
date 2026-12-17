// OWNER: S18 voice. Frozen exports used by S09 (read aloud), S11, S08 (auto-speak new notes).
// Server TTS when /api/speak says available, else window.speechSynthesis.
export async function speakText(_text: string): Promise<void> {
  // TODO(S18)
}
export function stopSpeaking(): void {
  // TODO(S18)
}
