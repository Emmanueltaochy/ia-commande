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

// Relance des paniers abandonnés : passage toutes les 5 minutes. Le choix des commandes
// est atomique en base, donc plusieurs instances peuvent tourner sans doublon.
if (env.PAYMENT_REMINDER_DELAY_MINUTES > 0) {
  setInterval(
    () => {
      container.paymentReminders
        .run()
        .catch((error: unknown) => logger.error({ err: error }, 'Relance des paniers : échec du passage'));
    },
    5 * 60 * 1000,
  ).unref();
}

// Photographie des indicateurs de la plateforme : au démarrage puis toutes les heures.
// La ligne du jour est simplement rafraîchie, ce qui construit l'historique de l'espace admin.
const captureSnapshot = () => {
  container.adminService
    .captureSnapshot()
    .catch((error: unknown) => logger.error({ err: error }, 'Photographie des indicateurs impossible'));
};
captureSnapshot();
setInterval(captureSnapshot, 60 * 60 * 1000).unref();

function shutdown(signal: string): void {
  logger.info({ signal }, 'Arrêt en cours');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
