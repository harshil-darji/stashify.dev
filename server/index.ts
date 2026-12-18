// OWNER: S01 server-core. Process entry: `tsx server/index.ts` (npm run dev:api / npm start).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Server } from 'node:http';

// node:sqlite still prints an ExperimentalWarning on every start. It is expected here, so hide
// that one warning and print every other warning as Node normally would.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  console.warn(`(node) ${w.name}: ${w.message}`);
});

// A .env file in the working directory is read if present. Real environment variables win.
const envFile = resolve(process.env.ENV_FILE ?? '.env');
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (e) {
    console.error(`[server] could not read ${envFile}: ${(e as Error).message}`);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const { loadConfig, configWarnings, ConfigError } = await import('./config');
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[config] ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
  // Imported after the warning filter so node:sqlite loads quietly.
  const { createApp } = await import('./app');
  const { startMaintenance } = await import('./db/maintenance');

  const { app, ctx } = createApp(config);
  const stopMaintenance = startMaintenance(ctx.db);
  for (const w of configWarnings(config)) console.warn(`[config] ${w}`);
  if (config.env === 'production' && !existsSync(resolve(config.webDist, 'index.html'))) {
    console.warn(`[server] ${config.webDist} has no index.html. Run \`npm run build\` first.`);
  }

  const server: Server = app.listen(config.port, config.host);
  server.on('listening', () => {
    const shown = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
    const where = config.env === 'production' ? config.publicUrl : `http://${shown}:${config.port} (app: ${config.publicUrl})`;
    console.log(`[server] ready on ${where} · ${config.env} · ai=${config.ai.disabled ? 'off' : config.ai.provider} · data=${config.dataDir}`);
    // No AI set up: use the owner's signed-in Claude Code, Codex or Grok, when there is one.
    void import('./settings/aiEngineAuto').then(({ autoPickAtStart }) => autoPickAtStart(ctx)).then((picked) => {
      if (picked) console.log(`[ai] no AI was set up; the owner's ${picked.slice(4)} command-line tool now answers.`);
    });
  });
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') console.error(`[server] port ${config.port} is already in use. Set PORT to another port.`);
    else if (e.code === 'EACCES') console.error(`[server] no permission to listen on ${config.host}:${config.port}.`);
    else console.error('[server]', e);
    process.exit(1);
  });

  let stopping = false;
  const shutdown = (sig: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${sig}: finishing open requests…`);
    stopMaintenance();
    // Open SSE streams would hold close() forever; give them a moment, then cut them.
    const force = setTimeout(() => {
      server.closeAllConnections?.();
    }, 5000);
    force.unref();
    server.close(() => {
      try { ctx.db.close(); } catch { /* already closed */ }
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => shutdown(sig));
}

main().catch((e) => {
  console.error('[server] failed to start:', e);
  process.exit(1);
});
