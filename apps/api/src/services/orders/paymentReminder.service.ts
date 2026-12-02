import type { Logger } from '../../config/logger.js';
import { formatLocalTime } from '../../lib/format.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { CustomerMessenger } from '../messaging/customerMessenger.js';

export interface PaymentReminderDeps {
  orders: Pick<OrdersRepository, 'claimPaymentReminders' | 'findById'>;
  merchants: Pick<MerchantsRepository, 'findById'>;
  messenger: Pick<CustomerMessenger, 'sendAboutOrder'>;
  logger: Logger;
  /** Délai sans paiement avant de relancer, en minutes. */
  delayMinutes: number;
}

/**
 * Relance des paniers abandonnés (offres Pro et Multi-boutiques) : un seul rappel par
 * commande, envoyé au client qui a reçu son lien de paiement mais n'a pas payé.
 * Le choix des commandes et leur marquage se font en base, de façon atomique.
 */
export class PaymentReminderService {
  constructor(private readonly deps: PaymentReminderDeps) {}

  /** Renvoie le nombre de rappels envoyés. */
  async run(): Promise<number> {
    const { logger } = this.deps;
    const orderIds = await this.deps.orders.claimPaymentReminders(this.deps.delayMinutes);
    let sent = 0;

    for (const orderId of orderIds) {
      try {
        const order = await this.deps.orders.findById(orderId);
        // Payée ou annulée entre la réservation et l'envoi : plus rien à rappeler.
        if (!order || order.status !== 'awaiting_payment' || !order.checkout_url) continue;
        const merchant = await this.deps.merchants.findById(order.merchant_id);
        if (!merchant) continue;

        const until = order.checkout_expires_at
          ? ` Le lien reste valable jusqu'à ${formatLocalTime(order.checkout_expires_at, merchant.timezone)}.`
          : '';
        const delivered = await this.deps.messenger.sendAboutOrder(
          order,
          merchant,
          `Votre commande chez ${merchant.name} est prête à partir, il ne manque que le paiement : ${order.checkout_url}${until}\nUne question ou un changement ? Répondez simplement à ce message.`,
        );
        if (delivered) sent += 1;
      } catch (error) {
        // Une relance ratée n'est pas rejouée (la commande est déjà marquée) : on préfère
        // un rappel manqué à un client relancé deux fois.
        logger.error({ err: error, orderId }, 'Relance de panier impossible');
      }
    }
    if (sent > 0) logger.info({ sent }, 'Paniers abandonnés relancés');
    return sent;
  }
}
