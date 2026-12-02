import type { Logger } from '../../config/logger.js';
import { formatLocalTime } from '../../lib/format.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { DeliveryStatus, MerchantRow, OrderRow } from '../../types/database.js';
import type {
  DeliveryNotifier,
  DeliveryStatusNotification,
} from '../orders/deliveryNotifier.js';
import type { WhatsAppAccountResolver } from './whatsappAccountResolver.js';
import type { WhatsAppClient } from './whatsappClient.js';

export function buildDeliveryMessage(
  status: DeliveryStatus,
  notification: Pick<DeliveryStatusNotification, 'trackingUrl' | 'dropoffEta' | 'courierName'>,
  order: Pick<OrderRow, 'order_number'>,
  merchant: Pick<MerchantRow, 'name' | 'timezone'>,
): string | null {
  const tracking = notification.trackingUrl ? `\nSuivi en direct : ${notification.trackingUrl}` : '';
  const eta = notification.dropoffEta
    ? ` Arrivée estimée vers ${formatLocalTime(notification.dropoffEta, merchant.timezone)}.`
    : '';
  const courier = notification.courierName ? `${notification.courierName}, votre coursier,` : 'Un coursier';

  switch (status) {
    case 'pickup':
      return `🛵 ${courier} est en route vers ${merchant.name} pour récupérer votre commande n°${order.order_number}.${tracking}`;
    case 'pickup_complete':
      return `📦 Votre commande n°${order.order_number} est en chemin !${eta}${tracking}`;
    case 'delivered':
      return `✅ Votre commande n°${order.order_number} a été livrée. Merci et à très vite chez ${merchant.name} !`;
    case 'canceled':
    case 'returned':
      return `⚠️ La livraison de votre commande n°${order.order_number} n'a pas pu aboutir. L'équipe de ${merchant.name} vous recontacte très vite pour trouver une solution.`;
    default:
      return null;
  }
}

export interface WhatsAppDeliveryNotifierDeps {
  orders: Pick<OrdersRepository, 'findById'>;
  customers: Pick<CustomersRepository, 'findById'>;
  merchants: Pick<MerchantsRepository, 'findById'>;
  messages: Pick<MessagesRepository, 'insert'>;
  accounts: Pick<WhatsAppAccountResolver, 'forMerchant'>;
  whatsapp: Pick<WhatsAppClient, 'sendText'>;
  logger: Logger;
}

/** Envoie au client, sur WhatsApp, chaque étape de sa livraison avec le lien de suivi. */
export class WhatsAppDeliveryNotifier implements DeliveryNotifier {
  constructor(private readonly deps: WhatsAppDeliveryNotifierDeps) {}

  async notifyStatusChange(notification: DeliveryStatusNotification): Promise<void> {
    const { delivery, status } = notification;
    const order = await this.deps.orders.findById(delivery.order_id);
    if (!order) return;

    const [customer, merchant] = await Promise.all([
      this.deps.customers.findById(order.customer_id),
      this.deps.merchants.findById(order.merchant_id),
    ]);
    if (!customer || !merchant) return;
    if (customer.channel !== 'whatsapp') {
      this.deps.logger.info({ orderId: order.id }, 'Notification de livraison : canal non pris en charge');
      return;
    }

    const text = buildDeliveryMessage(status, notification, order, merchant);
    if (!text) return;

    const account = await this.deps.accounts.forMerchant(merchant);
    await this.deps.whatsapp.sendText(account, customer.channel_user_id, text);

    // Gardé dans le fil : l'agent sait où en est la livraison si le client réécrit.
    if (order.conversation_id) {
      await this.deps.messages.insert({
        conversationId: order.conversation_id,
        merchantId: merchant.id,
        role: 'assistant',
        content: text,
      });
    }
  }
}
