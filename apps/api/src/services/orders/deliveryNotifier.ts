import type { Logger } from '../../config/logger.js';
import type { DeliveryRow, DeliveryStatus } from '../../types/database.js';

export interface DeliveryStatusNotification {
  delivery: DeliveryRow;
  status: DeliveryStatus;
  trackingUrl: string | null;
  dropoffEta: string | null;
  courierName: string | null;
}

/**
 * Prévient le client final d'un changement d'étape de sa livraison.
 * L'implémentation WhatsApp/Instagram arrive avec le module de messagerie (étape 3).
 */
export interface DeliveryNotifier {
  notifyStatusChange(notification: DeliveryStatusNotification): Promise<void>;
}

/** Statuts qui méritent un message au client (les autres sont du bruit pour lui). */
export const NOTIFIABLE_STATUSES: readonly DeliveryStatus[] = [
  'pickup', // coursier en route vers la boutique
  'pickup_complete', // colis récupéré
  'delivered',
  'canceled',
  'returned',
];

export class LoggingDeliveryNotifier implements DeliveryNotifier {
  constructor(private readonly logger: Logger) {}

  async notifyStatusChange(notification: DeliveryStatusNotification): Promise<void> {
    this.logger.info(
      {
        orderId: notification.delivery.order_id,
        status: notification.status,
        trackingUrl: notification.trackingUrl,
      },
      'Notification client (messagerie non branchée : journalisation seule)',
    );
  }
}
