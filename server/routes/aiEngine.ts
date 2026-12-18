// Owner only: the AI engine choice (shared/aiEngine.ts).
//   GET   /api/admin/ai-engine        -> AiEngineState (which CLIs are installed, their versions)
//   PATCH /api/admin/ai-engine        AiEnginePatch -> AiEngineState
//   POST  /api/admin/ai-engine/test   {engine, model?} -> AiEngineTestResponse
// Detection runs `<tool> --version` only. Nothing here logs in, reads credential files or
// touches the tools' tokens; the owner signs in to each tool in a terminal on the server.
import { Router } from 'express';
import { HttpError, badRequest, currentUser, h, type Ctx } from '../lib/http';
import { requireOwner } from '../auth/roles';
import { ProviderError, cliBins, cliProvider } from '../ai/provider/index';
import { detectAll } from '../ai/provider/cli';
import { effectiveEngine, getAiEngine, updateAiEngine, validateCliModel, cliEnginesPaused } from '../settings/aiEngine';
import {
  AI_ENGINE_ROUTES, CLI_ENGINES, CLI_ENGINE_LABELS, CLI_SIGN_IN_STEPS, isCliEngine,
  type AiEngineState, type AiEngineTestResponse,
} from '../../shared/aiEngine';

export const AI_ENGINE_TEST_PROMPT = 'Reply with OK';

async function engineState(ctx: Ctx, userId: string): Promise<AiEngineState> {
  const bins = cliBins(ctx);
  const found = await detectAll(bins);
  const saved = getAiEngine(ctx, userId);
  const row = ctx.db.prepare('SELECT openai_key FROM users WHERE id = ?').get(userId) as { openai_key: string | null } | undefined;
  return {
    engine: effectiveEngine(ctx, userId),
    hasOwnKey: Boolean(row?.openai_key),
    cliPaused: cliEnginesPaused(ctx),
    engines: CLI_ENGINES.map((id) => ({
      id,
      label: CLI_ENGINE_LABELS[id],
      // Only the command's name: a full path from CLAUDE_BIN etc. may hold the home directory.
      command: bins[id].split(/[\\/]/).pop() || bins[id],
      installed: found[id].installed,
      version: found[id].version,
      signIn: CLI_SIGN_IN_STEPS[id],
      model: saved.models[id] ?? null,
    })),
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
    if (!isCliEngine(body.engine)) throw badRequest(`engine must be one of ${CLI_ENGINES.join(', ')}.`);
    if (ctx.config.ai.disabled) {
      throw new HttpError(409, 'ai_disabled', 'AI is switched off on this server (AI_DISABLED), so nothing runs.');
    }
    const engine = body.engine;
    const model = body.model === undefined ? (getAiEngine(ctx, userId).models[engine] ?? null) : validateCliModel(body.model);
    // Stop the tool if the owner leaves before it answers.
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const started = Date.now();
    let out: AiEngineTestResponse;
    try {
      const result = await cliProvider(ctx, engine, model).complete({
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
