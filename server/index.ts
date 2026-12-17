// OWNER: S01 server-core.
import { loadConfig } from './config';
import { createApp } from './app';

const config = loadConfig();
const { app } = createApp(config);
const server = app.listen(config.port, () => {
  console.log(`[server] listening on http://127.0.0.1:${config.port} (${config.env}, ai=${config.ai.provider})`);
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
