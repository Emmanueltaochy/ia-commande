import type { Request, RequestHandler, Response } from 'express';
import type Stripe from 'stripe';
import type { Logger } from '../config/logger.js';
import type { MerchantsRepository } from '../repositories/merchants.repository.js';
import type { OrdersRepository } from '../repositories/orders.repository.js';
import type { WebhookEventsRepository } from '../repositories/webhookEvents.repository.js';
import type { BillingService } from '../services/billing/billing.service.js';
import type { OrderFulfillmentService } from '../services/orders/orderFulfillment.service.js';

export type StripeEventHandlers = Partial<Record<string, (event: Stripe.Event) => Promise<void>>>;

export interface StripeWebhookDeps {
  /** Vérifie la signature et renvoie l'événement ; lève une erreur si elle est invalide. */
  constructEvent: (rawBody: Buffer, signature: string, secret: string) => Stripe.Event;
  /** Secret de signature de CE point d'entrée (absent : le point d'entrée est désactivé). */
  secret: string | undefined;
  handlers: StripeEventHandlers;
  webhookEvents: Pick<WebhookEventsRepository, 'claim' | 'markProcessed' | 'markFailed'>;
  logger: Logger;
}

/**
 * Point d'entrée générique des webhooks Stripe.
 *   200  traité, déjà traité, ou type d'événement non géré
 *   400  signature absente ou invalide
 *   500  échec du traitement : Stripe rejouera l'événement (jusqu'à 3 jours)
 *   503  point d'entrée non configuré
 */
export function createStripeWebhookHandler(deps: StripeWebhookDeps): RequestHandler {
  const { logger } = deps;

  return async (req: Request, res: Response): Promise<void> => {
    if (!deps.secret) {
      res.status(503).json({ error: 'not_configured' });
      return;
    }
    const signature = req.get('stripe-signature');
    const rawBody: unknown = req.body;
    if (!signature || !Buffer.isBuffer(rawBody)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    let event: Stripe.Event;
    try {
      event = deps.constructEvent(rawBody, signature, deps.secret);
    } catch {
      logger.warn('Webhook Stripe : signature refusée');
      res.status(400).json({ error: 'invalid_signature' });
      return;
    }

    const handler = deps.handlers[event.type];
    if (!handler) {
      res.status(200).json({ received: true, handled: false });
      return;
    }

    const claim = await deps.webhookEvents.claim({
      provider: 'stripe',
      eventId: event.id,
      eventType: event.type,
      payload: event,
    });
    if (claim.outcome === 'duplicate') {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    try {
      await handler(event);
      await deps.webhookEvents.markProcessed(claim.id);
      res.status(200).json({ received: true });
    } catch (error) {
      logger.error({ err: error, eventId: event.id, type: event.type }, 'Webhook Stripe : échec du traitement');
      await deps.webhookEvents
        .markFailed(claim.id, error instanceof Error ? error.message : String(error))
        .catch((markError: unknown) => logger.error({ err: markError }, 'markFailed impossible'));
      res.status(500).json({ error: 'processing_failed' });
    }
  };
}

function orderIdOf(session: Stripe.Checkout.Session): string | null {
  return session.metadata?.order_id ?? session.client_reference_id ?? null;
}

/** Événements du compte plateforme : paiements des clients finaux. */
export function createPlatformEventHandlers(
  fulfillment: Pick<OrderFulfillmentService, 'handleCheckoutPaid' | 'handleCheckoutExpired'>,
  orders?: Pick<OrdersRepository, 'markRefundedByPaymentIntent'>,
  billing?: Pick<BillingService, 'syncSubscription'>,
): StripeEventHandlers {
  const onPaid = async (event: Stripe.Event): Promise<void> => {
    const session = event.data.object as Stripe.Checkout.Session;
    // Les souscriptions d'abonnement passent aussi par Checkout : elles sont suivies
    // par les événements `customer.subscription.*`, pas ici.
    if (session.mode && session.mode !== 'payment') return;
    await fulfillment.handleCheckoutPaid({
      sessionId: session.id,
      orderId: orderIdOf(session),
      paymentStatus: session.payment_status,
      paymentIntentId:
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? null),
    });
  };
  const onSubscription = async (event: Stripe.Event): Promise<void> => {
    const subscription = event.data.object as Stripe.Subscription;
    await billing?.syncSubscription({
      id: subscription.id,
      status: subscription.status,
      customerId:
        typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
      metadata: subscription.metadata ?? {},
    });
  };
  return {
    'customer.subscription.created': onSubscription,
    'customer.subscription.updated': onSubscription,
    'customer.subscription.deleted': onSubscription,
    'checkout.session.completed': onPaid,
    'checkout.session.async_payment_succeeded': onPaid,
    'checkout.session.expired': async (event) => {
      await fulfillment.handleCheckoutExpired(orderIdOf(event.data.object as Stripe.Checkout.Session));
    },
    'checkout.session.async_payment_failed': async (event) => {
      await fulfillment.handleCheckoutExpired(orderIdOf(event.data.object as Stripe.Checkout.Session));
    },
    // Remboursement fait depuis Stripe : la commande le reflète (remboursement intégral seulement).
    'charge.refunded': async (event) => {
      const charge = event.data.object as Stripe.Charge;
      const paymentIntentId =
        typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
      if (orders && charge.refunded && paymentIntentId) {
        await orders.markRefundedByPaymentIntent(paymentIntentId);
      }
    },
  };
}

/** Événements des comptes connectés : activation des paiements du commerçant. */
export function createConnectEventHandlers(
  merchants: Pick<MerchantsRepository, 'updateStripeStatus'>,
): StripeEventHandlers {
  return {
    'account.updated': async (event) => {
      const account = event.data.object as Stripe.Account;
      await merchants.updateStripeStatus(account.id, {
        chargesEnabled: account.charges_enabled,
        payoutsEnabled: account.payouts_enabled,
      });
    },
  };
}
