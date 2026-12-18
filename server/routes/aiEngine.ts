// Owner only: the AI engine choice (shared/aiEngine.ts).
//   GET   /api/admin/ai-engine        -> AiEngineState (which CLIs are installed, their versions)
//   PATCH /api/admin/ai-engine        AiEnginePatch -> AiEngineState
//   POST  /api/admin/ai-engine/test   {engine, model?} -> AiEngineTestResponse
// Detection asks each tool itself, through its harness adapter's detect(): its version, its own
// sign-in status command or a short protocol probe. Nothing here logs in, reads credential
// files or touches the tools' tokens; the owner signs in to each tool in a terminal on the server.
import { Router } from 'express';
import { HttpError, badRequest, currentUser, h, type Ctx } from '../lib/http';
import { requireOwner } from '../auth/roles';
import { ProviderError, cliProvider, cliSetup } from '../ai/provider/index';
import { detectEngines } from '../ai/provider/cli';
import { applyAutoPick, effectiveEngine, getAiEngine, updateAiEngine, validateCliModel, cliEnginesPaused } from '../settings/aiEngine';
import {
  AI_ENGINE_ROUTES, isCliEngine, normalizeEngine,
  type AiEngineState, type AiEngineTestResponse, type CliEngineInfo,
} from '../../shared/aiEngine';

export const AI_ENGINE_TEST_PROMPT = 'Reply with OK';

async function engineState(ctx: Ctx, userId: string): Promise<AiEngineState> {
  const found = await detectEngines(cliSetup(ctx));
  // Nothing set up yet: the first signed-in tool becomes the owner's engine.
  applyAutoPick(ctx, userId, found);
  const saved = getAiEngine(ctx, userId);
  const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  const engines: CliEngineInfo[] = found.map((e) => ({ ...e, model: saved.models[e.id] ?? null }));
  // Installed tools first; otherwise the adapters' own order.
  engines.sort((a, b) => Number(b.installed) - Number(a.installed));
  return {
    engine: effectiveEngine(ctx, userId),
    hasOwnKey: Boolean(row?.openai_key),
    cliPaused: cliEnginesPaused(ctx),
    engines,
  };
}

export function aiEngineRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(AI_ENGINE_ROUTES.engine, requireOwner(ctx));
  r.use(AI_ENGINE_ROUTES.engine, (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  r.get(AI_ENGINE_ROUTES.engine, h(async (_req, res) => {
    res.json(await engineState(ctx, currentUser(res).id));
  }));

  r.patch(AI_ENGINE_ROUTES.engine, h(async (req, res) => {
    const userId = currentUser(res).id;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const unknown = Object.keys(body).filter((k) => k !== 'engine' && k !== 'models');
    if (unknown.length) throw badRequest(`Unknown setting: ${unknown.join(', ')}.`);
    updateAiEngine(ctx, userId, { engine: body.engine, models: body.models });
    res.json(await engineState(ctx, userId));
  }));

  r.post(AI_ENGINE_ROUTES.test, h(async (req, res) => {
    const userId = currentUser(res).id;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const engine = normalizeEngine(body.engine);
    if (!isCliEngine(engine)) throw badRequest('engine must be one of the command-line tools this server lists.');
    if (ctx.config.ai.disabled) {
      throw new HttpError(409, 'ai_disabled', 'AI is switched off on this server (AI_DISABLED), so nothing runs.');
    }
    const model = body.model === undefined ? (getAiEngine(ctx, userId).models[engine] ?? null) : validateCliModel(body.model);
    const provider = cliProvider(ctx, engine, model);
    if (!provider) throw badRequest('engine must be one of the command-line tools this server lists.');
    // Stop the tool if the owner leaves before it answers.
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const started = Date.now();
    let out: AiEngineTestResponse;
    try {
      const result = await provider.complete({
        messages: [{ role: 'user', content: AI_ENGINE_TEST_PROMPT }],
        json: false,
        maxTokens: 20,
        signal: ac.signal,
      });
      out = { ok: true, reply: result.text.trim().slice(0, 200), message: null, ms: Date.now() - started };
    } catch (e) {
      const message = e instanceof ProviderError ? e.message : 'The test could not run.';
      out = { ok: false, reply: null, message, ms: Date.now() - started };
    }
    res.json(out);
  }));

  return r;
}
