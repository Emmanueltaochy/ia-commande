import express, { type Express } from 'express';
import type { Logger } from './config/logger.js';
import { createErrorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { createCors } from './middlewares/cors.js';
import { createApiRouter, type ApiHandlers } from './routes/api.routes.js';
import { createWebhookRouter, type WebhookHandlers } from './routes/webhooks.routes.js';

export interface AppDeps {
  logger: Logger;
  webhooks: WebhookHandlers;
  /** API du dashboard ; absente dans les tests qui ne portent que sur les webhooks. */
  api?: ApiHandlers;
  corsAllowedOrigins?: string[];
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Avant express.json() : les webhooks ont besoin du corps brut.
  app.use('/webhooks', createWebhookRouter(deps.webhooks));

  if (deps.api) {
    app.use('/api', createCors(deps.corsAllowedOrigins ?? []), createApiRouter(deps.api));
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));
  return app;
}
