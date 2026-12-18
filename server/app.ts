// OWNER: S01 server-core. createApp is the frozen entry used by server/index.ts and tests.
//
// Request pipeline:
//   security headers → /api: CSRF guard (JSON only) → Origin guard → JSON body parser → no-store
//   → slice routers (server/routes/index.ts) → JSON 404 for unknown /api routes
//   → production: static web/dist + SPA fallback → error middleware
import express from 'express';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { openDb, type DB } from './db/index';
import type { Config } from './config';
import { csrfGuard, errorMiddleware, securityHeaders, type Ctx } from './lib/http';
import { mountRoutes } from './routes/index';
import { originGuard } from './lib/origin';

export interface AppHandle {
  app: express.Express;
  ctx: Ctx;
}

/** JSON bodies: Yjs sync updates (base64, docs up to 5 MB) are the largest. */
const JSON_LIMIT = '8mb';

export function createApp(config: Config, opts: { db?: DB; now?: () => number; webDist?: string } = {}): AppHandle {
  const db = opts.db ?? openDb(config.dbPath);
  const ctx: Ctx = { db, config, now: opts.now ?? Date.now };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ?? 'loopback');
  app.set('etag', 'strong');

  app.use(securityHeaders(config));
  app.use('/api', csrfGuard());
  app.use('/api', originGuard(config));
  app.use('/api', express.json({ limit: JSON_LIMIT }));
  app.use('/api', (_req, res, next) => {
    // Private data: never cached unless a route says otherwise (assets set their own policy).
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  mountRoutes(app, ctx);

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'not_found', message: 'No such route.' }); });

  mountWebApp(app, config, opts.webDist ?? config.webDist);

  app.use(errorMiddleware);
  return { app, ctx };
}

/** In production, serve the built client with an SPA fallback. In development Vite serves it. */
function mountWebApp(app: express.Express, config: Config, dist: string | undefined): void {
  const index = dist ? join(dist, 'index.html') : '';
  const isPageRequest = (req: express.Request) => req.method === 'GET' || req.method === 'HEAD';

  if (config.env !== 'production') {
    app.use((req, res, next) => {
      if (!isPageRequest(req)) { next(); return; }
      res.status(404).type('text/plain').send(
        `This is the API server. In development the app is served by Vite at ${config.publicUrl}\n`,
      );
    });
    return;
  }

  if (!dist || !existsSync(index)) {
    app.use((req, res, next) => {
      if (!isPageRequest(req)) { next(); return; }
      res.status(503).type('text/plain').send('The web app has not been built yet. Run `npm run build`, then restart the server.\n');
    });
    return;
  }

  app.use(
    express.static(dist, {
      index: false,
      redirect: false,
      dotfiles: 'ignore',
      setHeaders(res, filePath) {
        // Vite fingerprints everything under assets/, so it can be cached forever.
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
        else if (filePath.startsWith(join(dist, 'assets'))) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'public, max-age=3600');
      },
    }),
  );

  // SPA fallback: any page route that isn't a file gets index.html. A missing file
  // (a path whose last segment has an extension) stays a real 404 so broken asset
  // links don't silently load HTML.
  app.use((req, res, next) => {
    if (!isPageRequest(req)) { next(); return; }
    const last = req.path.split('/').pop() ?? '';
    if (extname(last)) {
      res.status(404).type('text/plain').send('Not found\n');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(index, (err) => { if (err) next(err); });
  });
}
