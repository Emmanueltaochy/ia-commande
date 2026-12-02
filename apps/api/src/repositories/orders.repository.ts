import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { OrderStatus } from '../types/database.js';

/** Statuts depuis lesquels un événement de livraison a le droit de faire évoluer la commande. */
const DELIVERY_DRIVEN_STATUSES: OrderStatus[] = [
  'paid',
  'delivery_requested',
  'in_delivery',
  'delivery_failed',
];

export class OrdersRepository {
  constructor(private readonly db: Db) {}

  /**
   * Répercute l'avancement de la course sur la commande. Sans effet si la commande est
   * déjà livrée, annulée ou remboursée : un webhook tardif ne doit pas la « ressusciter ».
   */
  async applyDeliveryProgress(
    orderId: string,
    status: OrderStatus,
    timestamps: { delivered_at?: string } = {},
  ): Promise<void> {
    const { error } = await this.db
      .from('orders')
      .update({ status, ...timestamps })
      .eq('id', orderId)
      .in('status', DELIVERY_DRIVEN_STATUSES);
    if (error) throw new DatabaseError('orders.applyDeliveryProgress', error);
  }
}
