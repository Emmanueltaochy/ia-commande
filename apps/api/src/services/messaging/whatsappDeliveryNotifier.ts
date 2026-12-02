import { formatLocalTime } from '../../lib/format.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { DeliveryStatus, MerchantRow, OrderRow } from '../../types/database.js';
import type {
  DeliveryNotifier,
  DeliveryStatusNotification,
} from '../orders/deliveryNotifier.js';
import type { CustomerMessenger } from './customerMessenger.js';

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
  merchants: Pick<MerchantsRepository, 'findById'>;
  messenger: Pick<CustomerMessenger, 'sendAboutOrder'>;
}

/** Envoie au client chaque étape de sa livraison, avec le lien de suivi. */
export class WhatsAppDeliveryNotifier implements DeliveryNotifier {
  constructor(private readonly deps: WhatsAppDeliveryNotifierDeps) {}

  async notifyStatusChange(notification: DeliveryStatusNotification): Promise<void> {
    const order = await this.deps.orders.findById(notification.delivery.order_id);
    if (!order) return;
    const merchant = await this.deps.merchants.findById(order.merchant_id);
    if (!merchant) return;

    const text = buildDeliveryMessage(notification.status, notification, order, merchant);
    if (text) await this.deps.messenger.sendAboutOrder(order, merchant, text);
  }
}
