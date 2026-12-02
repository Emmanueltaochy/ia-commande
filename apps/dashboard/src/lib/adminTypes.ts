import type { Currency } from './types';

export interface CurrencyRevenue {
  currency: Currency;
  mrrSubscriptions: number;
  transactionFees30d: number;
  overageMonth: number;
  subscribers: number;
}

export interface CurrencyVolume {
  currency: Currency;
  gmv_30d: number;
  gmv_prev_30d: number;
  gmv_total: number;
  fees_30d: number;
  fees_total: number;
  delivery_fees_30d: number;
  orders_30d: number;
  orders_prev_30d: number;
  orders_total: number;
  refunded_total: number;
  overage_month: number;
}

export interface AdminOverview {
  generated_at: string;
  merchants: {
    total: number; trialing: number; active: number; past_due: number; canceled: number;
    new_30d: number; churned_30d: number; subscribers_30d_ago: number; activated: number; active_30d: number;
    with_whatsapp: number; with_instagram: number; with_payments: number; with_delivery: number;
    with_catalog: number; ai_paused: number;
    by_plan: Record<string, number>; by_country: Record<string, number>; by_vertical: Record<string, number>;
  };
  revenue: CurrencyRevenue[];
  customPlanSubscribers: number;
  churn_rate_30d: number | null;
  by_currency: CurrencyVolume[];
  funnel_30d: {
    conversations: number; customer_messages: number; checkouts: number; paid: number; delivered: number;
    delivery_failed: number; refunded: number; canceled: number; paid_whatsapp: number; paid_instagram: number;
    avg_delivery_minutes: number | null;
  };
  customers: { total: number; buyers: number; repeat_buyers: number };
  catalog_products: number;
  operations: { webhooks_failed_7d: number; orders_awaiting_courier: number; subscriptions_past_due: number };
  daily: Array<{ day: string; currency: Currency; orders: number; gmv: number; fees: number }>;
  monthly: Array<{ month: string; new_merchants: number; new_subscribers: number; churned: number }>;
}

export interface AdminMerchant {
  id: string; name: string; vertical: string; country: string; currency: Currency;
  contact_email: string | null; plan: string; subscription_status: string;
  created_at: string; subscribed_at: string | null; canceled_at: string | null;
  ai_paused: boolean; has_whatsapp: boolean; has_instagram: boolean; has_delivery: boolean;
  has_payments: boolean; products: number; customers: number;
  orders_total: number; orders_30d: number; gmv_total: number; gmv_30d: number;
  fees_total: number; fees_30d: number; last_order_at: string | null;
}

export interface AdminHistoryDay {
  day: string;
  revenue: CurrencyRevenue[];
  merchants: number;
  subscribers: number;
}
