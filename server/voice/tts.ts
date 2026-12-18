// OWNER: S18 voice. Server text-to-speech for reading AI notes aloud.
// Order of preference for a request:
//   1. the configured provider's own speak() (S04),
//   2. our own OpenAI-compatible POST {baseUrl}/audio/speech call (for openai configs),
//   3. a short silent MP3 for the mock provider (deterministic, offline).
// TTS is only offered when TTS_MODEL is set and AI is not switched off.
import type { Ctx } from '../lib/http';
import type { SpeakStatus } from '../../shared/api';
import { getProvider } from '../ai/provider';
import { ProviderError } from '../ai/provider/types';
import { getOwnAi } from '../settings/ownAi';
import { ownKeyAllowed } from '../settings/aiEngine';

/** Longest text one request may speak. */
export const MAX_SPEAK_CHARS = 4000;
/** Accepted playback speed range (matches Prefs.voiceSpeed). */
export const MIN_SPEED = 0.75;
export const MAX_SPEED = 1.5;
const FALLBACK_VOICE = 'alloy';

export interface SpeechAudio { audio: Buffer; mime: string }

type Backend =
  | { kind: 'provider'; speak: (text: string, voice: string, speed: number, signal?: AbortSignal) => Promise<SpeechAudio> }
  | { kind: 'openai' }
  | { kind: 'mock' };

function backend(ctx: Ctx, userId: string): Backend | null {
  const { config } = ctx;
  if (!config.tts.model || config.ai.disabled || config.ai.provider === 'none') return null;
  const p = getProvider(ctx, userId);
  if (p?.speak) {
    const speak = p.speak.bind(p);
    return { kind: 'provider', speak };
  }
  const name = p?.name ?? config.ai.provider;
  if (name === 'mock') return { kind: 'mock' };
  if (name === 'openai') return { kind: 'openai' };
  return null;
}

/** What GET /api/speak reports. */
export function ttsStatus(ctx: Ctx, userId: string): SpeakStatus {
  const available = backend(ctx, userId) !== null;
  return { available, voices: available ? voiceList(ctx) : [] };
}

export function voiceList(ctx: Ctx): string[] {
  return ctx.config.tts.voices.length ? ctx.config.tts.voices : [FALLBACK_VOICE];
}

/** The requested voice if the server offers it, else the preferred one, else the first. */
export function pickVoice(ctx: Ctx, requested: string | null | undefined, preferred: string | null | undefined): string {
  const voices = voiceList(ctx);
  if (requested && voices.includes(requested)) return requested;
  if (preferred && voices.includes(preferred)) return preferred;
  return voices[0];
}

export function clampSpeed(speed: number | undefined | null): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

/** Synthesize `text`. Throws ProviderError on upstream failure; returns null when unavailable. */
export async function synthesize(
  ctx: Ctx,
  userId: string,
  text: string,
  voice: string,
  speed: number,
  signal?: AbortSignal,
): Promise<SpeechAudio | null> {
  const b = backend(ctx, userId);
  if (!b) return null;
  if (b.kind === 'mock') return { audio: SILENT_MP3, mime: 'audio/mpeg' };
  if (b.kind === 'provider') {
    try {
      return await b.speak(text, voice, speed, signal);
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (signal?.aborted) throw new ProviderError('Speech request was cancelled.');
      throw new ProviderError('Speech request failed.');
    }
  }
  // A user's own key may come with their own base URL; the server key only ever goes to the
  // server's configured URL (never to a URL a user picked).
  const own = ownConnection(ctx, userId);
  return openAiSpeech({
    baseUrl: own ? (own.baseUrl ?? ctx.config.ai.baseUrl) : ctx.config.ai.baseUrl,
    apiKey: own ? own.apiKey : ctx.config.ai.apiKey,
    model: ctx.config.tts.model as string,
    text,
    voice,
    speed,
    timeoutMs: ctx.config.ai.timeoutMs,
    signal,
  });
}

function ownConnection(ctx: Ctx, userId: string): { apiKey: string; baseUrl: string | null } | null {
  try {
    // The owner may have picked the server's provider over their own key.
    return ownKeyAllowed(ctx, userId) ? getOwnAi(ctx, userId) : null;
  } catch {
    return null;
  }
}

export interface OpenAiSpeechOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  text: string;
  voice: string;
  speed: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** POST {baseUrl}/audio/speech (OpenAI-compatible). The key is never logged or echoed. */
export async function openAiSpeech(o: OpenAiSpeechOptions): Promise<SpeechAudio> {
  const signals = [AbortSignal.timeout(o.timeoutMs)];
  if (o.signal) signals.push(o.signal);
  let res: Response;
  try {
    res = await fetch(`${o.baseUrl.replace(/\/$/, '')}/audio/speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(o.apiKey ? { Authorization: `Bearer ${o.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: o.model, input: o.text, voice: o.voice, speed: o.speed, response_format: 'mp3' }),
      signal: AbortSignal.any(signals),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    throw new ProviderError(name === 'TimeoutError' ? 'Speech request timed out.' : 'Could not reach the speech service.');
  }
  if (!res.ok) {
    // Drain the body without echoing it (it may contain request details).
    await res.arrayBuffer().catch(() => undefined);
    throw new ProviderError(`Speech service answered ${res.status}.`, res.status);
  }
  const audio = Buffer.from(await res.arrayBuffer());
  if (audio.length === 0) throw new ProviderError('Speech service returned no audio.');
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  return { audio, mime: type.startsWith('audio/') ? type : 'audio/mpeg' };
}

/**
 * About 0.2s of silence as MPEG-1 Layer III: 8 frames, 32 kbps, 44.1 kHz, mono.
 * Each frame is a 4-byte header (FF FB 10 C0) followed by zeroed side info and data,
 * which decoders play as silence.
 */
export const SILENT_MP3: Buffer = (() => {
  const frameBytes = 104; // floor(144 * 32000 / 44100)
  const frames = 8; // 8 * 1152 samples / 44100 Hz ≈ 0.21 s
  const buf = Buffer.alloc(frameBytes * frames);
  for (let i = 0; i < frames; i++) buf.set([0xff, 0xfb, 0x10, 0xc0], i * frameBytes);
  return buf;
})();
