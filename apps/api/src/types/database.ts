/** Types des lignes Supabase utilisées par le backend (voir supabase/migrations). */

export type Currency = 'EUR' | 'CHF';

export type DeliveryStatus =
  | 'pending'
  | 'pickup'
  | 'pickup_complete'
  | 'dropoff'
  | 'delivered'
  | 'canceled'
  | 'returned';

export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'delivery_requested'
  | 'in_delivery'
  | 'delivered'
  | 'canceled'
  | 'delivery_failed'
  | 'refunded';

export type WebhookProvider = 'meta' | 'stripe' | 'uber';

export interface MerchantIntegrationRow {
  merchant_id: string;
  whatsapp_access_token_enc: string | null;
  instagram_access_token_enc: string | null;
  uber_customer_id: string | null;
  uber_client_id: string | null;
  uber_client_secret_enc: string | null;
  uber_webhook_signing_key_enc: string | null;
}

export interface DeliveryRow {
  id: string;
  order_id: string;
  merchant_id: string;
  uber_delivery_id: string;
  uber_quote_id: string | null;
  status: DeliveryStatus;
  fee_cents: number | null;
  currency: Currency | null;
  tracking_url: string | null;
  courier_name: string | null;
  courier_phone: string | null;
  courier_vehicle_type: string | null;
  pickup_eta: string | null;
  dropoff_eta: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  canceled_at: string | null;
  cancel_reason: string | null;
  last_notified_status: DeliveryStatus | null;
  raw: unknown;
  created_at: string;
  updated_at: string;
}
