// OWNER: S18 voice.
//   GET  /api/speak  -> SpeakStatus (server TTS available + its voices)
//   POST /api/speak  SpeakRequest -> audio bytes (audio/mpeg from the mock or an OpenAI-compatible server)
// 400 for empty or > MAX_SPEAK_CHARS text, 503 tts_unavailable, 429 limit / rate_limited, 502 model_error.
// Reading a note aloud is not a new AI response, so it is checked against the monthly limit
// but recorded uncounted; a per-user rate limit keeps it from being abused.
import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError, badRequest, currentUser, h, type Ctx } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { ROUTES } from '../../shared/api';
import { assertUnderLimit, recordUsage } from '../ai/usage';
import { ProviderError } from '../ai/provider/types';
import { getPrefs } from '../settings/prefs';
import { MAX_SPEAK_CHARS, clampSpeed, pickVoice, synthesize, ttsStatus } from '../voice/tts';

const SpeakBody = z.object({
  text: z.string(),
  voice: z.string().max(100).nullish(),
  speed: z.number().finite().nullish(),
});

function userKey(req: Request): string {
  const u = req.res?.locals.user as { id?: string } | undefined;
  return `speak:${u?.id ?? req.ip ?? 'unknown'}`;
}

export function speakRouter(ctx: Ctx): Router {
  const r = Router();

  r.get(ROUTES.speak, h((_req, res) => {
    const user = currentUser(res);
    res.json(ttsStatus(ctx, user.id));
  }));

  r.post(
    ROUTES.speak,
    rateLimit({ windowMs: 60_000, max: 60, key: userKey }),
    h(async (req, res) => {
      const user = currentUser(res);
      const parsed = SpeakBody.safeParse(req.body);
      if (!parsed.success) throw badRequest('Send the text to read aloud.');
      const text = parsed.data.text.trim();
      if (!text) throw badRequest('There is nothing to read aloud.');
      if (text.length > MAX_SPEAK_CHARS) throw badRequest(`Text to read aloud is limited to ${MAX_SPEAK_CHARS} characters.`);

      if (!ttsStatus(ctx, user.id).available) {
        throw new HttpError(503, 'tts_unavailable', 'Server speech is not set up. Your browser can read aloud instead.');
      }
      assertUnderLimit(ctx, user.id);

      let preferred: string | null = null;
      try { preferred = getPrefs(ctx, user.id).voiceName; } catch { /* prefs unavailable: use the default voice */ }
      const voice = pickVoice(ctx, parsed.data.voice, preferred);
      const speed = clampSpeed(parsed.data.speed);

      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });

      let out;
      try {
        out = await synthesize(ctx, user.id, text, voice, speed, ac.signal);
      } catch (e) {
        recordUsage(ctx, user.id, { task: 'speak', counted: false });
        if (e instanceof ProviderError) throw new HttpError(502, 'model_error', 'Speech could not be made just now.');
        throw e;
      }
      if (!out) throw new HttpError(503, 'tts_unavailable', 'Server speech is not set up. Your browser can read aloud instead.');
      recordUsage(ctx, user.id, { task: 'speak', counted: false });

      res.setHeader('Content-Type', out.mime);
      res.setHeader('Content-Length', String(out.audio.length));
      res.setHeader('Cache-Control', 'no-store');
      res.end(out.audio);
    }),
  );

  return r;
}
