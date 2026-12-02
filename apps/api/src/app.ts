import express, { type Express } from 'express';
import type { Logger } from './config/logger.js';
import { createErrorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { createWebhookRouter, type WebhookHandlers } from './routes/webhooks.routes.js';

export interface AppDeps {
  logger: Logger;
  webhooks: WebhookHandlers;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Avant express.json() : les webhooks ont besoin du corps brut.
  app.use('/webhooks', createWebhookRouter(deps.webhooks));

  app.use(express.json({ limit: '1mb' }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));
  return app;
}
