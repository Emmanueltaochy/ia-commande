import express, { Router, type RequestHandler } from 'express';

export interface WebhookHandlers {
  uber: RequestHandler;
  whatsappVerify: RequestHandler;
  whatsapp: RequestHandler;
  instagram: RequestHandler;
  stripe: RequestHandler;
  stripeConnect: RequestHandler;
}

/**
 * Routes des webhooks. Elles reçoivent le corps BRUT (Buffer) : les signatures HMAC
 * portent sur les octets exacts envoyés, pas sur un JSON re-sérialisé.
 */
export function createWebhookRouter(handlers: WebhookHandlers): Router {
  const router = Router();
  const rawBody = express.raw({ type: '*/*', limit: '1mb' });

  router.post('/uber', rawBody, handlers.uber);
  router.get('/whatsapp', handlers.whatsappVerify);
  router.post('/whatsapp', rawBody, handlers.whatsapp);
  // Meta vérifie l'abonnement Instagram de la même façon que celui de WhatsApp.
  router.get('/instagram', handlers.whatsappVerify);
  router.post('/instagram', rawBody, handlers.instagram);
  router.post('/stripe', rawBody, handlers.stripe);
  router.post('/stripe/connect', rawBody, handlers.stripeConnect);

  return router;
}
