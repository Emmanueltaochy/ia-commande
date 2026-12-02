import type { Request, RequestHandler, Response } from 'express';
import type { Logger } from '../config/logger.js';
import { fromInstagram, type InboundEvent } from '../services/messaging/inboundEvent.js';
import { verifyMetaSignature } from '../services/messaging/metaSignature.js';
import type { InstagramWebhookPayload } from '../types/instagram.js';

export interface InstagramWebhookDeps {
  appSecret: string;
  dispatch: (event: InboundEvent) => Promise<void>;
  logger: Logger;
}

export function extractInstagramEvents(payload: InstagramWebhookPayload): InboundEvent[] {
  const events: InboundEvent[] = [];
  for (const entry of payload.entry ?? []) {
    if (!entry?.id) continue;
    for (const messaging of entry.messaging ?? []) {
      const event = fromInstagram(String(entry.id), messaging);
      if (event) events.push(event);
    }
  }
  return events;
}

/**
 * POST /webhooks/instagram — messages privés Instagram. Même principe que WhatsApp :
 * signature vérifiée, accusé de réception immédiat, traitement en arrière-plan.
 * (La vérification GET de l'abonnement est commune aux deux canaux.)
 */
export function createInstagramWebhookHandler(deps: InstagramWebhookDeps): RequestHandler {
  const { logger } = deps;

  return (req: Request, res: Response): void => {
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    if (!verifyMetaSignature(rawBody, req.get('x-hub-signature-256'), deps.appSecret)) {
      logger.warn('Webhook Instagram : signature refusée');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }
    let payload: InstagramWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as InstagramWebhookPayload;
    } catch {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }

    res.status(200).json({ received: true });

    if (payload?.object !== 'instagram') return;
    for (const event of extractInstagramEvents(payload)) {
      deps.dispatch(event).catch((error: unknown) => {
        logger.error({ err: error, messageId: event.messageId }, 'Webhook Instagram : échec du traitement');
      });
    }
  };
}
