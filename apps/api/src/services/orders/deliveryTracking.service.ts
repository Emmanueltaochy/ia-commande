import type { Logger } from '../../config/logger.js';
import type { DeliveriesRepository, DeliveryUpdate } from '../../repositories/deliveries.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { DeliveryRow, DeliveryStatus, OrderStatus } from '../../types/database.js';
import type { UberWebhookEvent } from '../../types/uber.js';
import { isStatusProgression, parseDeliveryStatus } from '../uber/uberMappers.js';
import { NOTIFIABLE_STATUSES, type DeliveryNotifier } from './deliveryNotifier.js';

const ORDER_STATUS_BY_DELIVERY_STATUS: Record<DeliveryStatus, OrderStatus> = {
  pending: 'delivery_requested',
  pickup: 'delivery_requested',
  pickup_complete: 'in_delivery',
  dropoff: 'in_delivery',
  delivered: 'delivered',
  canceled: 'delivery_failed',
  returned: 'delivery_failed',
};

export type DeliveryStatusOutcome = 'applied' | 'ignored' | 'unknown_delivery';

export interface DeliveryTrackingDeps {
  deliveries: Pick<DeliveriesRepository, 'findByUberDeliveryId' | 'update'>;
  orders: Pick<OrdersRepository, 'applyDeliveryProgress'>;
  notifier: DeliveryNotifier;
  logger: Logger;
  now?: () => Date;
}

/**
 * Applique un événement `event.delivery_status` d'Uber : met à jour la course et la
 * commande, puis prévient le client une seule fois par étape.
 */
export class DeliveryTrackingService {
  constructor(private readonly deps: DeliveryTrackingDeps) {}

  async handleStatusEvent(event: UberWebhookEvent): Promise<DeliveryStatusOutcome> {
    const { logger } = this.deps;
    const uberDeliveryId = event.delivery_id ?? event.data?.id;
    const status = parseDeliveryStatus(event.status ?? event.data?.status);

    if (!uberDeliveryId || !status) {
      logger.warn(
        { eventId: event.id, status: event.status },
        'Webhook Uber : événement sans course ou au statut inconnu, ignoré',
      );
      return 'ignored';
    }

    const delivery = await this.deps.deliveries.findByUberDeliveryId(uberDeliveryId);
    if (!delivery) {
      return 'unknown_delivery';
    }

    const progressed = isStatusProgression(delivery.status, status);
    const nowIso = (this.deps.now?.() ?? new Date()).toISOString();
    const data = event.data;

    // Les infos de suivi (coursier, heures estimées) sont rafraîchies même si le statut n'avance pas.
    const changes: DeliveryUpdate = {
      ...(data?.tracking_url && { tracking_url: data.tracking_url }),
      ...(data?.courier?.name && { courier_name: data.courier.name }),
      ...(data?.courier?.phone_number && { courier_phone: data.courier.phone_number }),
      ...(data?.courier?.vehicle_type && { courier_vehicle_type: data.courier.vehicle_type }),
      ...(data?.pickup_eta && { pickup_eta: data.pickup_eta }),
      ...(data?.dropoff_eta && { dropoff_eta: data.dropoff_eta }),
    };

    if (progressed) {
      changes.status = status;
      changes.raw = data ?? event;
      if (status === 'pickup_complete') changes.picked_up_at = nowIso;
      if (status === 'delivered') changes.delivered_at = nowIso;
      if (status === 'canceled' || status === 'returned') {
        changes.canceled_at = nowIso;
        changes.cancel_reason = data?.undeliverable_reason ?? status;
      }
    }

    if (Object.keys(changes).length > 0) {
      await this.deps.deliveries.update(delivery.id, changes);
    }

    if (!progressed) {
      logger.debug(
        { uberDeliveryId, current: delivery.status, received: status },
        'Webhook Uber : statut déjà atteint ou dépassé',
      );
      return 'ignored';
    }

    await this.deps.orders.applyDeliveryProgress(
      delivery.order_id,
      ORDER_STATUS_BY_DELIVERY_STATUS[status],
      status === 'delivered' ? { delivered_at: nowIso } : {},
    );
    logger.info(
      { orderId: delivery.order_id, uberDeliveryId, from: delivery.status, to: status },
      'Course Uber : changement de statut',
    );

    await this.notifyCustomer({ ...delivery, ...changes } as DeliveryRow, status);
    return 'applied';
  }

  private async notifyCustomer(delivery: DeliveryRow, status: DeliveryStatus): Promise<void> {
    if (!NOTIFIABLE_STATUSES.includes(status) || delivery.last_notified_status === status) {
      return;
    }
    try {
      await this.deps.notifier.notifyStatusChange({
        delivery,
        status,
        trackingUrl: delivery.tracking_url,
        dropoffEta: delivery.dropoff_eta,
        courierName: delivery.courier_name,
      });
      await this.deps.deliveries.update(delivery.id, { last_notified_status: status });
    } catch (error) {
      // Une notification ratée ne doit pas faire échouer le webhook : l'état en base est juste,
      // et rejouer l'événement n'y changerait rien.
      this.deps.logger.error(
        { err: error, orderId: delivery.order_id, status },
        'Notification client impossible',
      );
    }
  }
}
