/** Lignes Supabase lues par le dashboard (voir supabase/migrations). */

export type Currency = 'EUR' | 'CHF';

export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'delivery_requested'
  | 'in_delivery'
  | 'delivered'
  | 'canceled'
  | 'delivery_failed'
  | 'refunded';

export type DeliveryStatus =
  | 'pending'
  | 'pickup'
  | 'pickup_complete'
  | 'dropoff'
  | 'delivered'
  | 'canceled'
  | 'returned';

export interface Merchant {
  id: string;
  name: string;
  currency: Currency;
  timezone: string;
  ai_paused: boolean;
  plan: 'starter' | 'pro' | 'multi';
  stripe_account_id: string | null;
  stripe_charges_enabled: boolean;
}

export interface OrderItem {
  product_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
}

export interface Delivery {
  id: string;
  status: DeliveryStatus;
  tracking_url: string | null;
  courier_name: string | null;
  courier_vehicle_type: string | null;
  pickup_eta: string | null;
  dropoff_eta: string | null;
  cancel_reason: string | null;
  created_at: string;
}

export interface Order {
  id: string;
  order_number: number;
  status: OrderStatus;
  items: OrderItem[];
  currency: Currency;
  subtotal_cents: number;
  delivery_fee_cents: number;
  total_cents: number;
  dropoff_name: string | null;
  dropoff_address: string;
  dropoff_notes: string | null;
  requires_age_check: boolean;
  estimated_dropoff_at: string | null;
  paid_at: string | null;
  delivered_at: string | null;
  created_at: string;
  deliveries: Delivery[];
}

export interface Product {
  id: string;
  name: string;
  category: string | null;
  price_cents: number;
  currency: Currency;
  stock_quantity: number | null;
  is_available: boolean;
  requires_age_check: boolean;
}

/** Produit proposé par l'IA à l'import, avant validation. */
export interface ImportedProduct {
  name: string;
  description: string | null;
  category: string | null;
  price_cents: number;
  sku: string | null;
  stock_quantity: number | null;
  requires_age_check: boolean;
}
