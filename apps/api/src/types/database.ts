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

export type Channel = 'whatsapp' | 'instagram';
export type MerchantPlan = 'starter' | 'pro' | 'multi';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';
export type ConversationStatus = 'active' | 'awaiting_payment' | 'human_handoff' | 'closed';
export type MessageRole = 'customer' | 'assistant' | 'merchant' | 'tool' | 'system';
export type MessageContentType =
  | 'text'
  | 'audio'
  | 'image'
  | 'interactive'
  | 'tool_call'
  | 'tool_result';

export interface MerchantRow {
  id: string;
  name: string;
  slug: string;
  vertical: string;
  contact_email: string | null;
  country: 'FR' | 'BE' | 'CH';
  currency: Currency;
  locale: string;
  timezone: string;
  pickup_address: string | null;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  pickup_phone: string | null;
  pickup_instructions: string | null;
  prep_time_minutes: number;
  opening_hours: Record<string, Array<[string, string]>>;
  ai_paused: boolean;
  ai_instructions: string | null;
  whatsapp_phone_number_id: string | null;
  whatsapp_display_number: string | null;
  instagram_account_id: string | null;
  plan: MerchantPlan;
  subscription_status: SubscriptionStatus;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  included_orders: number;
  overage_fee_cents: number;
  transaction_fee_bps: number;
  stripe_account_id: string | null;
  stripe_charges_enabled: boolean;
  stripe_payouts_enabled: boolean;
}

export interface CustomerRow {
  id: string;
  merchant_id: string;
  channel: Channel;
  channel_user_id: string;
  display_name: string | null;
  phone: string | null;
  default_address: string | null;
  default_dropoff_notes: string | null;
  orders_count: number;
}

/** Dernier devis Uber présenté au client, conservé pour le checkout. */
export interface StoredQuote {
  quoteId: string;
  feeCents: number;
  currency: Currency;
  expiresAt: string;
  dropoffEta: string;
  /** Adresse exacte pour laquelle le devis a été calculé. */
  address: string;
}

export interface ConversationContext {
  lastQuote?: StoredQuote;
}

export interface ConversationRow {
  id: string;
  merchant_id: string;
  customer_id: string;
  channel: Channel;
  status: ConversationStatus;
  ai_paused: boolean;
  context: ConversationContext;
  last_inbound_at: string | null;
  last_message_at: string | null;
}

/** Appel d'outil demandé par le modèle (format neutre, stocké dans `messages.tool_calls`). */
export interface StoredToolCall {
  id: string;
  name: string;
  /** Arguments JSON bruts, tels que produits par le modèle. */
  arguments: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  merchant_id: string;
  role: MessageRole;
  content_type: MessageContentType;
  content: string | null;
  media_id: string | null;
  media_mime_type: string | null;
  tool_calls: StoredToolCall[] | null;
  tool_call_id: string | null;
  external_message_id: string | null;
  created_at: string;
}

export interface ProductRow {
  id: string;
  merchant_id: string;
  name: string;
  description: string | null;
  category: string | null;
  price_cents: number;
  currency: Currency;
  stock_quantity: number | null;
  is_available: boolean;
  requires_age_check: boolean;
}

export type ProductSearchResult = Pick<
  ProductRow,
  | 'id'
  | 'name'
  | 'description'
  | 'category'
  | 'price_cents'
  | 'currency'
  | 'stock_quantity'
  | 'requires_age_check'
> & { score: number };

export interface OrderItem {
  product_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
}

export interface OrderRow {
  id: string;
  merchant_id: string;
  customer_id: string;
  conversation_id: string | null;
  order_number: number;
  channel: Channel;
  status: OrderStatus;
  items: OrderItem[];
  currency: Currency;
  subtotal_cents: number;
  delivery_fee_cents: number;
  total_cents: number;
  application_fee_cents: number;
  dropoff_name: string | null;
  dropoff_phone: string | null;
  dropoff_address: string;
  dropoff_notes: string | null;
  requires_age_check: boolean;
  uber_quote_id: string | null;
  uber_quote_expires_at: string | null;
  estimated_dropoff_at: string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  checkout_url: string | null;
  checkout_expires_at: string | null;
}
