import type { Request, RequestHandler, Response } from 'express';
import type { Logger } from '../config/logger.js';
import { fromWhatsApp, type InboundEvent } from '../services/messaging/inboundEvent.js';
import { verifyMetaSignature } from '../services/messaging/metaSignature.js';
import type { InboundWhatsAppEvent, WhatsAppWebhookPayload } from '../types/whatsapp.js';

export interface WhatsAppWebhookDeps {
  appSecret: string;
  verifyToken: string;
  /** Traite un message entrant. Appelé APRÈS la réponse HTTP, sans être attendu. */
  dispatch: (event: InboundEvent) => Promise<void>;
  logger: Logger;
}

/** Aplatit la charge utile Meta en une liste de messages entrants. */
export function extractInboundEvents(payload: WhatsAppWebhookPayload): InboundWhatsAppEvent[] {
  const events: InboundWhatsAppEvent[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (change.field !== 'messages' || !value?.messages?.length) continue;
      const phoneNumberId = value.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      for (const message of value.messages) {
        if (!message?.id || !message.from) continue;
        const contact = value.contacts?.find((candidate) => candidate.wa_id === message.from);
        events.push({ phoneNumberId, contactName: contact?.profile?.name ?? null, message });
      }
    }
  }
  return events;
}

/**
 * GET /webhooks/whatsapp — vérification de l'abonnement par Meta (à la configuration).
 */
export function createWhatsAppVerifyHandler(
  deps: Pick<WhatsAppWebhookDeps, 'verifyToken'>,
): RequestHandler {
  return (req: Request, res: Response): void => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === deps.verifyToken && typeof challenge === 'string') {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.sendStatus(403);
  };
}

/**
 * POST /webhooks/whatsapp — messages entrants.
 *
 * Meta attend un 200 rapide et rejoue sinon : on accuse réception immédiatement, puis
 * le traitement (transcription, agent, réponse) se poursuit en arrière-plan. Les rejeux
 * sont neutralisés par l'identifiant unique de chaque message.
 */
export function createWhatsAppWebhookHandler(deps: WhatsAppWebhookDeps): RequestHandler {
  const { logger } = deps;

  return (req: Request, res: Response): void => {
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    if (!verifyMetaSignature(rawBody, req.get('x-hub-signature-256'), deps.appSecret)) {
      logger.warn('Webhook WhatsApp : signature refusée');
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }

    let payload: WhatsAppWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as WhatsAppWebhookPayload;
    } catch {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }

    res.status(200).json({ received: true });

    if (payload?.object !== 'whatsapp_business_account') return;
    for (const whatsappEvent of extractInboundEvents(payload)) {
      const event = fromWhatsApp(whatsappEvent);
      deps.dispatch(event).catch((error: unknown) => {
        logger.error(
          { err: error, messageId: event.messageId },
          'Webhook WhatsApp : échec du traitement du message',
        );
      });
    }
  };
}
