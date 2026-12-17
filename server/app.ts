// OWNER: S01 server-core. createApp is the frozen entry used by server/index.ts and tests.
import express from 'express';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, type DB } from './db/index';
import type { Config } from './config';
import { errorMiddleware, type Ctx } from './lib/http';
import { mountRoutes } from './routes/index';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export interface AppHandle {
  app: express.Express;
  ctx: Ctx;
}

export function createApp(config: Config, opts: { db?: DB; now?: () => number } = {}): AppHandle {
  const db = opts.db ?? openDb(config.dbPath);
  const ctx: Ctx = { db, config, now: opts.now ?? Date.now };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (config.env === 'production') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
    next();
  });
  app.use('/api', express.json({ limit: '6mb' }));

  mountRoutes(app, ctx);

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'not_found', message: 'No such route.' }); });

  const dist = join(root, 'web', 'dist');
  if (config.env === 'production' && existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => { res.sendFile(join(dist, 'index.html')); });
  }

  app.use(errorMiddleware);
  return { app, ctx };
}
