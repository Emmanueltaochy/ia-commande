import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { Logger } from '../config/logger.js';
import type { WebhookEventsRepository } from '../repositories/webhookEvents.repository.js';
import type { DeliveryTrackingService } from '../services/orders/deliveryTracking.service.js';
import { verifyUberSignature } from '../services/uber/uberWebhookSignature.js';
import type { UberWebhookEvent } from '../types/uber.js';

export interface UberWebhookDeps {
  /** Clé de signature du webhook pour un `customer_id` Uber (null si aucune n'est configurée). */
  resolveSigningKey: (customerId: string | undefined) => Promise<string | null>;
  webhookEvents: Pick<WebhookEventsRepository, 'claim' | 'markProcessed' | 'markFailed'>;
  tracking: Pick<DeliveryTrackingService, 'handleStatusEvent'>;
  logger: Logger;
}

/**
 * POST /webhooks/uber — statuts de livraison Uber Direct.
 *
 * Codes de réponse (Uber ne rejoue que sur 5xx ou absence de réponse, 3 envois au plus) :
 *   200  traité, déjà traité, ou événement qui ne nous concerne pas
 *   400  corps illisible
 *   401  signature absente ou invalide
 *   503  à rejouer : erreur interne, ou course pas encore enregistrée chez nous
 *
 * La route doit être montée avec `express.raw()` : la signature porte sur le corps brut.
 */
export function createUberWebhookHandler(deps: UberWebhookDeps): RequestHandler {
  const { logger } = deps;

  return async (req: Request, res: Response): Promise<void> => {
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }

    let event: UberWebhookEvent;
    try {
      event = JSON.parse(rawBody.toString('utf8')) as UberWebhookEvent;
    } catch {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
    if (typeof event !== 'object' || event === null || typeof event.kind !== 'string') {
      res.status(400).json({ error: 'invalid_event' });
      return;
    }

    // Le `customer_id` (non encore authentifié) ne sert qu'à choisir la clé ; c'est la
    // vérification HMAC qui authentifie réellement la requête.
    const customerId = typeof event.customer_id === 'string' ? event.customer_id : undefined;
    const signingKey = await deps.resolveSigningKey(customerId);
    const signature = req.get('x-uber-signature') ?? req.get('x-postmates-signature');
    if (!signingKey || !verifyUberSignature(rawBody, signature, signingKey)) {
      logger.warn({ customerId, hasKey: Boolean(signingKey) }, 'Webhook Uber : signature refusée');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }

    // `event.courier_update` (position du coursier, toutes les ~20 s) n'est ni stocké ni traité.
    if (event.kind !== 'event.delivery_status') {
      res.status(200).json({ received: true, handled: false });
      return;
    }

    const eventId =
      typeof event.id === 'string' && event.id.length > 0
        ? event.id
        : createHash('sha256').update(rawBody).digest('hex');

    const claim = await deps.webhookEvents.claim({
      provider: 'uber',
      eventId,
      eventType: event.kind,
      payload: event,
    });
    if (claim.outcome === 'duplicate') {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    try {
      const outcome = await deps.tracking.handleStatusEvent(event);
      if (outcome === 'unknown_delivery') {
        // Le webhook peut devancer l'enregistrement de la course : on demande un nouvel envoi.
        await deps.webhookEvents.markFailed(claim.id, 'unknown_delivery');
        logger.warn({ eventId, deliveryId: event.delivery_id }, 'Webhook Uber : course inconnue');
        res.status(503).json({ error: 'unknown_delivery' });
        return;
      }
      await deps.webhookEvents.markProcessed(claim.id);
      res.status(200).json({ received: true, outcome });
    } catch (error) {
      logger.error({ err: error, eventId }, 'Webhook Uber : échec du traitement');
      await deps.webhookEvents
        .markFailed(claim.id, error instanceof Error ? error.message : String(error))
        .catch((markError: unknown) => logger.error({ err: markError }, 'markFailed impossible'));
      res.status(503).json({ error: 'processing_failed' });
    }
  };
}
