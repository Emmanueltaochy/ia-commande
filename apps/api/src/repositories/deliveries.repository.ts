import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { DeliveryRow } from '../types/database.js';
import type { Delivery } from '../types/uber.js';

export type DeliveryUpdate = Partial<
  Pick<
    DeliveryRow,
    | 'status'
    | 'tracking_url'
    | 'courier_name'
    | 'courier_phone'
    | 'courier_vehicle_type'
    | 'pickup_eta'
    | 'dropoff_eta'
    | 'picked_up_at'
    | 'delivered_at'
    | 'canceled_at'
    | 'cancel_reason'
    | 'last_notified_status'
    | 'raw'
  >
>;

export class DeliveriesRepository {
  constructor(private readonly db: Db) {}

  /** Enregistre une course qui vient d'être créée chez Uber (idempotent sur `uber_delivery_id`). */
  async upsertFromUber(orderId: string, merchantId: string, delivery: Delivery): Promise<DeliveryRow> {
    const { data, error } = await this.db
      .from('deliveries')
      .upsert(
        {
          order_id: orderId,
          merchant_id: merchantId,
          uber_delivery_id: delivery.uberDeliveryId,
          uber_quote_id: delivery.quoteId,
          status: delivery.status,
          fee_cents: delivery.feeCents,
          currency: delivery.currency,
          tracking_url: delivery.trackingUrl,
          courier_name: delivery.courierName,
          courier_phone: delivery.courierPhone,
          courier_vehicle_type: delivery.courierVehicleType,
          pickup_eta: delivery.pickupEta,
          dropoff_eta: delivery.dropoffEta,
          raw: delivery.raw,
        },
        { onConflict: 'uber_delivery_id' },
      )
      .select('*')
      .single();
    if (error) throw new DatabaseError('deliveries.upsertFromUber', error);
    return data as DeliveryRow;
  }

  async findByUberDeliveryId(uberDeliveryId: string): Promise<DeliveryRow | null> {
    const { data, error } = await this.db
      .from('deliveries')
      .select('*')
      .eq('uber_delivery_id', uberDeliveryId)
      .maybeSingle();
    if (error) throw new DatabaseError('deliveries.findByUberDeliveryId', error);
    return data as DeliveryRow | null;
  }

  async update(id: string, changes: DeliveryUpdate): Promise<void> {
    const { error } = await this.db.from('deliveries').update(changes).eq('id', id);
    if (error) throw new DatabaseError('deliveries.update', error);
  }

  /** Dernière course créée pour une commande (il peut y en avoir plusieurs après un échec). */
  async findLatestByOrderId(orderId: string): Promise<DeliveryRow | null> {
    const { data, error } = await this.db
      .from('deliveries')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new DatabaseError('deliveries.findLatestByOrderId', error);
    return data as DeliveryRow | null;
  }
}
