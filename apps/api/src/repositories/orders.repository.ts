import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { OrderRow, OrderStatus } from '../types/database.js';

export type NewOrder = Pick<
  OrderRow,
  | 'merchant_id'
  | 'customer_id'
  | 'conversation_id'
  | 'channel'
  | 'items'
  | 'currency'
  | 'subtotal_cents'
  | 'delivery_fee_cents'
  | 'total_cents'
  | 'application_fee_cents'
  | 'dropoff_name'
  | 'dropoff_phone'
  | 'dropoff_address'
  | 'dropoff_notes'
  | 'requires_age_check'
  | 'uber_quote_id'
  | 'uber_quote_expires_at'
  | 'estimated_dropoff_at'
>;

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

  /** Crée la commande en attente de paiement (le numéro est attribué par la base). */
  async create(order: NewOrder): Promise<OrderRow> {
    const { data, error } = await this.db.from('orders').insert(order).select('*').single();
    if (error) throw new DatabaseError('orders.create', error);
    return data as OrderRow;
  }

  async findById(id: string): Promise<OrderRow | null> {
    const { data, error } = await this.db.from('orders').select('*').eq('id', id).maybeSingle();
    if (error) throw new DatabaseError('orders.findById', error);
    return data as OrderRow | null;
  }

  async attachCheckout(
    id: string,
    checkout: { sessionId: string; url: string; expiresAt: string | null },
  ): Promise<void> {
    const { error } = await this.db
      .from('orders')
      .update({
        stripe_checkout_session_id: checkout.sessionId,
        checkout_url: checkout.url,
        checkout_expires_at: checkout.expiresAt,
      })
      .eq('id', id);
    if (error) throw new DatabaseError('orders.attachCheckout', error);
  }

  /** Annule une commande tant qu'elle n'a pas été payée. */
  async cancelUnpaid(id: string, reason: string): Promise<void> {
    const { error } = await this.db
      .from('orders')
      .update({ status: 'canceled', canceled_at: new Date().toISOString(), cancel_reason: reason })
      .eq('id', id)
      .eq('status', 'awaiting_payment');
    if (error) throw new DatabaseError('orders.cancelUnpaid', error);
  }

  /**
   * Passe la commande à « payée » (fonction SQL atomique `mark_order_paid` : statut,
   * stock, compteurs client). Renvoie false si elle n'était plus en attente de paiement.
   */
  async markPaid(id: string, paymentIntentId: string | null): Promise<boolean> {
    const { data, error } = await this.db.rpc('mark_order_paid', {
      p_order_id: id,
      p_payment_intent_id: paymentIntentId,
    });
    if (error) throw new DatabaseError('orders.markPaid', error);
    return data === true;
  }

  async setStatus(id: string, status: OrderStatus): Promise<void> {
    const { error } = await this.db.from('orders').update({ status }).eq('id', id);
    if (error) throw new DatabaseError('orders.setStatus', error);
  }

  /** Remboursement intégral constaté chez Stripe. Renvoie false si aucune commande ne correspond. */
  async markRefundedByPaymentIntent(paymentIntentId: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('orders')
      .update({ status: 'refunded' })
      .eq('stripe_payment_intent_id', paymentIntentId)
      .neq('status', 'refunded')
      .select('id');
    if (error) throw new DatabaseError('orders.markRefundedByPaymentIntent', error);
    return (data ?? []).length > 0;
  }

  /**
   * Réserve les commandes impayées à relancer (fonction SQL `claim_payment_reminders`,
   * qui les marque comme relancées dans la même opération).
   */
  async claimPaymentReminders(olderThanMinutes: number, limit = 50): Promise<string[]> {
    const { data, error } = await this.db.rpc('claim_payment_reminders', {
      p_older_than: `${olderThanMinutes} minutes`,
      p_limit: limit,
    });
    if (error) throw new DatabaseError('orders.claimPaymentReminders', error);
    return (data ?? []) as string[];
  }
}
