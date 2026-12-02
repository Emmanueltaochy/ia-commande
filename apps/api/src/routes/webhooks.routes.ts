import express, { Router, type RequestHandler } from 'express';

export interface WebhookHandlers {
  uber: RequestHandler;
}

/**
 * Routes des webhooks. Elles reçoivent le corps BRUT (Buffer) : les signatures HMAC
 * portent sur les octets exacts envoyés, pas sur un JSON re-sérialisé.
 */
export function createWebhookRouter(handlers: WebhookHandlers): Router {
  const router = Router();
  const rawBody = express.raw({ type: '*/*', limit: '1mb' });

  router.post('/uber', rawBody, handlers.uber);

  return router;
}
