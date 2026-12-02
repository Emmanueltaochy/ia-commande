import type { RequestHandler } from 'express';
import { z } from 'zod';
import { currentMerchant } from '../middlewares/auth.js';
import type { OrdersRepository } from '../repositories/orders.repository.js';
import type { OrderFulfillmentService } from '../services/orders/orderFulfillment.service.js';

export function createOrdersController(deps: {
  orders: Pick<OrdersRepository, 'findById'>;
  fulfillment: Pick<OrderFulfillmentService, 'requestDelivery'>;
}) {
  /**
   * POST /api/orders/:orderId/delivery — relance la course Uber d'une commande payée
   * dont la livraison a échoué.
   */
  const retryDelivery: RequestHandler = async (req, res) => {
    const orderId = z.string().uuid().safeParse(req.params.orderId);
    const order = orderId.success ? await deps.orders.findById(orderId.data) : null;
    // Même réponse pour une commande inconnue et pour celle d'un autre commerçant.
    if (!order || order.merchant_id !== currentMerchant(res).id) {
      res.status(404).json({ error: 'order_not_found' });
      return;
    }
    const outcome = await deps.fulfillment.requestDelivery(order.id);
    switch (outcome.status) {
      case 'requested':
      case 'already_requested':
        res.json({
          status: outcome.status,
          delivery: {
            id: outcome.delivery.id,
            status: outcome.delivery.status,
            tracking_url: outcome.delivery.tracking_url,
          },
        });
        return;
      case 'failed':
        res.status(502).json({ error: 'delivery_failed', reason: outcome.reason });
        return;
      case 'not_applicable':
        res.status(409).json({ error: 'not_applicable', reason: outcome.reason });
    }
  };

  return { retryDelivery };
}
