// OWNER: S01 server-core. REGISTRY: one router file per slice. Do not add routes here;
// add them inside your own router file. Public routers are mounted before requireUser.
import type { Express } from 'express';
import type { Ctx } from '../lib/http';
import { requireUser } from '../auth/middleware';
import { healthRouter } from './health';
import { authRouter } from './auth';
import { publicShareRouter, sharesRouter } from './shares';
import { settingsRouter } from './settings';
import { memoryRouter } from './memory';
import { foldersRouter } from './folders';
import { notesRouter } from './notes';
import { searchRouter } from './search';
import { thoughtsRouter } from './thoughts';
import { aiStatusRouter } from './aiStatus';
import { aiRouter } from './ai';
import { chatRouter } from './chat';
import { personasRouter } from './personas';
import { assetsRouter } from './assets';
import { speakRouter } from './speak';
import { welcomeRouter } from './welcome';
import { devicesRouter } from './devices';
import { adminRouter } from './admin';
import { aiEngineRouter } from './aiEngine';
import { connectorsPublicRouter, connectorsRouter } from './connectors';

export function mountRoutes(app: Express, ctx: Ctx): void {
  // public
  app.use(healthRouter(ctx));
  app.use(authRouter(ctx));
  app.use(publicShareRouter(ctx)); // /api/public/shares/:token, also asset reads with ?share=
  app.use(connectorsPublicRouter(ctx)); // /api/connectors/oauth/callback
  // signed-in
  const auth = requireUser(ctx);
  app.use('/api', auth);
  app.use(settingsRouter(ctx));
  app.use(memoryRouter(ctx));
  app.use(foldersRouter(ctx));
  app.use(notesRouter(ctx));
  app.use(searchRouter(ctx));
  app.use(thoughtsRouter(ctx));
  app.use(aiStatusRouter(ctx));
  app.use(aiRouter(ctx));
  app.use(chatRouter(ctx));
  app.use(personasRouter(ctx));
  app.use(sharesRouter(ctx));
  app.use(assetsRouter(ctx));
  app.use(speakRouter(ctx));
  app.use(welcomeRouter(ctx));
  app.use(devicesRouter(ctx));
  app.use(adminRouter(ctx));
  app.use(aiEngineRouter(ctx)); // owner only: /api/admin/ai-engine
  app.use(connectorsRouter(ctx));
}
