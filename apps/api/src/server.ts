import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { buildContainer } from './container.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const container = buildContainer(env, logger);
const app = createApp({
  logger,
  webhooks: container.webhooks,
  api: container.api,
  corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS,
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API Click-to-Deliver démarrée');
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'Arrêt en cours');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
