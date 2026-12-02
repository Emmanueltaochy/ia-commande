import type { Logger } from '../../config/logger.js';
import { AppError, ConfigurationError, UberDirectError } from '../../lib/errors.js';
import { formatLocalTime } from '../../lib/format.js';
import type { DeliveriesRepository } from '../../repositories/deliveries.repository.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { DeliveryRow, MerchantRow, OrderRow } from '../../types/database.js';
import type { CustomerMessenger } from '../messaging/customerMessenger.js';
import type { UberDirectService } from '../uber/uberDirect.service.js';

/** Âge minimum contrôlé par le coursier pour les produits réservés aux majeurs. */
const LEGAL_AGE = 18;

export interface PaidCheckout {
  sessionId: string;
  orderId: string | null;
  paymentStatus: string;
  paymentIntentId: string | null;
}

export type DeliveryRequestOutcome =
  | { status: 'requested'; delivery: DeliveryRow }
  | { status: 'already_requested'; delivery: DeliveryRow }
  | { status: 'failed'; reason: string }
  | { status: 'not_applicable'; reason: string };

export interface OrderFulfillmentDeps {
  orders: Pick<OrdersRepository, 'findById' | 'markPaid' | 'setStatus' | 'cancelUnpaid'>;
  merchants: Pick<MerchantsRepository, 'findById'>;
  deliveries: Pick<DeliveriesRepository, 'findLatestByOrderId' | 'upsertFromUber'>;
  uber: Pick<UberDirectService, 'createDelivery'>;
  messenger: Pick<CustomerMessenger, 'sendAboutOrder'>;
  /** Déclare la commande payée à la facturation de l'abonnement (à l'usage). */
  onOrderPaid?: (order: OrderRow) => Promise<void>;
  logger: Logger;
  now?: () => Date;
}

/**
 * Exécution d'une commande payée : encaissement constaté, course Uber déclenchée,
 * client prévenu. Chaque méthode peut être rejouée sans effet de bord (webhook Stripe
 * reçu deux fois, nouvel essai après une panne).
 */
export class OrderFulfillmentService {
  constructor(private readonly deps: OrderFulfillmentDeps) {}

  /** Webhook `checkout.session.completed` (ou `async_payment_succeeded`). */
  async handleCheckoutPaid(checkout: PaidCheckout): Promise<void> {
    const { logger } = this.deps;
    if (checkout.paymentStatus !== 'paid') {
      // Moyen de paiement différé : Stripe enverra `async_payment_succeeded`.
      logger.info({ sessionId: checkout.sessionId }, 'Session terminée, paiement en attente');
      return;
    }
    if (!checkout.orderId) {
      logger.warn({ sessionId: checkout.sessionId }, 'Session Stripe sans commande associée');
      return;
    }
    const order = await this.deps.orders.findById(checkout.orderId);
    if (!order) {
      logger.warn({ sessionId: checkout.sessionId, orderId: checkout.orderId }, 'Commande introuvable');
      return;
    }
    if (order.stripe_checkout_session_id && order.stripe_checkout_session_id !== checkout.sessionId) {
      logger.error(
        { orderId: order.id, sessionId: checkout.sessionId },
        'Paiement reçu sur une session qui ne correspond pas à la commande',
      );
      return;
    }

    const justPaid = await this.deps.orders.markPaid(order.id, checkout.paymentIntentId);
    if (!justPaid && order.status !== 'paid') {
      if (order.status === 'canceled') {
        logger.error({ orderId: order.id }, 'Paiement reçu pour une commande annulée : à rembourser');
      }
      return; // déjà traitée
    }
    logger.info({ orderId: order.id, orderNumber: order.order_number }, 'Commande payée');
    if (justPaid) await this.deps.onOrderPaid?.(order).catch(() => undefined);
    await this.requestDelivery(order.id);
  }

  /** Webhook `checkout.session.expired` : le lien n'a pas été payé à temps. */
  async handleCheckoutExpired(orderId: string | null): Promise<void> {
    if (orderId) await this.deps.orders.cancelUnpaid(orderId, 'checkout_expired');
  }

  /**
   * Déclenche la course Uber d'une commande payée et prévient le client.
   * Appelée après le paiement, ou depuis le dashboard pour relancer après un échec.
   */
  async requestDelivery(orderId: string): Promise<DeliveryRequestOutcome> {
    const { logger } = this.deps;
    const order = await this.deps.orders.findById(orderId);
    if (!order) return { status: 'not_applicable', reason: 'order_not_found' };
    if (order.status !== 'paid' && order.status !== 'delivery_failed') {
      return { status: 'not_applicable', reason: `order_${order.status}` };
    }

    const existing = await this.deps.deliveries.findLatestByOrderId(order.id);
    if (existing && existing.status !== 'canceled' && existing.status !== 'returned') {
      await this.deps.orders.setStatus(order.id, 'delivery_requested');
      return { status: 'already_requested', delivery: existing };
    }

    const merchant = await this.deps.merchants.findById(order.merchant_id);
    if (!merchant) return { status: 'not_applicable', reason: 'merchant_not_found' };

    let delivery: DeliveryRow;
    try {
      const created = await this.deps.uber.createDelivery(merchant.id, this.deliveryInput(order, merchant));
      delivery = await this.deps.deliveries.upsertFromUber(order.id, merchant.id, created);
    } catch (error) {
      if (!(error instanceof UberDirectError) && !(error instanceof ConfigurationError)) throw error;
      const reason = error instanceof UberDirectError ? error.uberCode : error.code;
      logger.error({ err: error, orderId: order.id }, 'Commande payée mais course Uber impossible');
      await this.deps.orders.setStatus(order.id, 'delivery_failed');
      await this.notify(
        order,
        merchant,
        `✅ Paiement reçu pour votre commande n°${order.order_number}, merci !\n⚠️ Nous n'arrivons pas à réserver un coursier pour le moment : l'équipe de ${merchant.name} vous recontacte très vite.`,
      );
      return { status: 'failed', reason };
    }

    await this.deps.orders.setStatus(order.id, 'delivery_requested');
    const eta = delivery.dropoff_eta ?? order.estimated_dropoff_at;
    await this.notify(
      order,
      merchant,
      `✅ Paiement reçu, merci ! Votre commande n°${order.order_number} est confirmée.\n🛵 Un coursier vient la récupérer chez ${merchant.name}.` +
        (eta ? ` Arrivée estimée vers ${formatLocalTime(eta, merchant.timezone)}.` : '') +
        (delivery.tracking_url ? `\nSuivi en direct : ${delivery.tracking_url}` : ''),
    );
    return { status: 'requested', delivery };
  }

  private deliveryInput(order: OrderRow, merchant: MerchantRow) {
    if (!merchant.pickup_address || !merchant.pickup_phone) {
      throw new ConfigurationError(
        `Adresse ou téléphone de retrait manquant pour le commerçant ${merchant.id}`,
      );
    }
    if (!order.dropoff_phone) {
      throw new AppError(`Commande ${order.id} sans téléphone de livraison`, 500, 'invalid_order');
    }
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const quoteStillValid =
      order.uber_quote_id !== null &&
      order.uber_quote_expires_at !== null &&
      new Date(order.uber_quote_expires_at).getTime() > now;

    return {
      orderId: order.id,
      reference: `Commande n°${order.order_number}`,
      // Devis expiré entre-temps (le client a tardé à payer) : Uber recalcule le tarif.
      quoteId: quoteStillValid ? order.uber_quote_id : null,
      pickup: {
        name: merchant.name,
        address: merchant.pickup_address,
        latitude: merchant.pickup_latitude,
        longitude: merchant.pickup_longitude,
        phone: merchant.pickup_phone,
        notes: merchant.pickup_instructions,
      },
      dropoff: {
        name: order.dropoff_name ?? 'Client',
        address: order.dropoff_address,
        phone: order.dropoff_phone,
        notes: order.dropoff_notes,
      },
      items: order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unitPriceCents: item.unit_price_cents,
      })),
      manifestTotalValueCents: order.subtotal_cents,
      ...(order.requires_age_check && { minAge: LEGAL_AGE }),
    };
  }

  /** Un message client qui ne part pas ne doit pas faire échouer l'exécution de la commande. */
  private async notify(order: OrderRow, merchant: MerchantRow, text: string): Promise<void> {
    try {
      await this.deps.messenger.sendAboutOrder(order, merchant, text);
    } catch (error) {
      this.deps.logger.error({ err: error, orderId: order.id }, 'Message client impossible');
    }
  }
}
