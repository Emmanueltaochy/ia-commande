import { centsToDecimal, toCsv } from '../../lib/csv.js';
import { DatabaseError } from '../../lib/errors.js';
import type { Db } from '../../lib/supabase.js';
import type { Currency } from '../../types/database.js';

/**
 * Prix catalogue des abonnements, en centimes. Sert uniquement à ESTIMER le revenu
 * récurrent : le montant réellement facturé (remises, codes promo) est dans Stripe.
 */
export const LIST_PRICE_CENTS: Record<string, Partial<Record<Currency, number>>> = {
  starter: { EUR: 12_900, CHF: 17_900 },
  pro: { EUR: 22_900, CHF: 29_900 },
};

export interface CurrencyRevenue {
  currency: Currency;
  /** Abonnements au prix catalogue (hors Multi-boutiques, sur devis). */
  mrrSubscriptions: number;
  /** Commissions sur les paniers encaissés, 30 derniers jours. */
  transactionFees30d: number;
  /** Commandes au-delà du forfait, mois civil en cours. */
  overageMonth: number;
  subscribers: number;
}

export interface AdminMerchantRow {
  id: string; name: string; vertical: string; country: string; currency: Currency;
  contact_email: string | null; plan: string; subscription_status: string;
  created_at: string; subscribed_at: string | null; canceled_at: string | null;
  ai_paused: boolean; has_whatsapp: boolean; has_instagram: boolean; has_delivery: boolean;
  has_payments: boolean; products: number; customers: number;
  orders_total: number; orders_30d: number; gmv_total: number; gmv_30d: number;
  fees_total: number; fees_30d: number; last_order_at: string | null;
}

interface RawOverview {
  merchants: { churned_30d: number; subscribers_30d_ago: number; [key: string]: unknown };
  subscribers: Array<{ plan: string; currency: Currency; merchants: number }>;
  by_currency: Array<{ currency: Currency; fees_30d: number; overage_month: number; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** Revenu par devise à partir des abonnés et des volumes : pur calcul, testable sans base. */
export function computeRevenue(overview: RawOverview): { revenue: CurrencyRevenue[]; customPlanSubscribers: number } {
  const byCurrency = new Map<Currency, CurrencyRevenue>();
  const entry = (currency: Currency) => {
    let value = byCurrency.get(currency);
    if (!value) {
      value = { currency, mrrSubscriptions: 0, transactionFees30d: 0, overageMonth: 0, subscribers: 0 };
      byCurrency.set(currency, value);
    }
    return value;
  };
  let customPlanSubscribers = 0;
  for (const group of overview.subscribers) {
    const price = LIST_PRICE_CENTS[group.plan]?.[group.currency];
    const target = entry(group.currency);
    target.subscribers += group.merchants;
    if (price === undefined) customPlanSubscribers += group.merchants;
    else target.mrrSubscriptions += price * group.merchants;
  }
  for (const stats of overview.by_currency) {
    const target = entry(stats.currency);
    target.transactionFees30d = Number(stats.fees_30d);
    target.overageMonth = Number(stats.overage_month);
  }
  return {
    revenue: [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    customPlanSubscribers,
  };
}

/** Attrition mensuelle : abonnés perdus sur 30 jours / abonnés il y a 30 jours. Null si non mesurable. */
export function churnRate(merchants: RawOverview['merchants']): number | null {
  const base = Number(merchants.subscribers_30d_ago);
  return base > 0 ? Number(merchants.churned_30d) / base : null;
}

/** Données de l'espace admin : agrégats calculés en base, exports pour un dossier de cession. */
export class AdminService {
  constructor(private readonly db: Db) {}

  async isAdmin(userId: string): Promise<boolean> {
    const { count, error } = await this.db
      .from('platform_admins')
      .select('user_id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (error) throw new DatabaseError('platform_admins.isAdmin', error);
    return (count ?? 0) > 0;
  }

  async overview() {
    const { data, error } = await this.db.rpc('admin_overview');
    if (error) throw new DatabaseError('admin_overview', error);
    const raw = data as RawOverview;
    return { ...raw, ...computeRevenue(raw), churn_rate_30d: churnRate(raw.merchants) };
  }

  async merchants(): Promise<AdminMerchantRow[]> {
    const { data, error } = await this.db.rpc('admin_merchants');
    if (error) throw new DatabaseError('admin_merchants', error);
    return (data ?? []) as AdminMerchantRow[];
  }

  /** Historique quotidien des indicateurs (un an), pour les courbes d'évolution. */
  async history(): Promise<Array<{ day: string; revenue: CurrencyRevenue[]; merchants: number; subscribers: number }>> {
    const { data, error } = await this.db
      .from('platform_daily_snapshots')
      .select('day, payload')
      .order('day', { ascending: true })
      .limit(366);
    if (error) throw new DatabaseError('platform_daily_snapshots.history', error);
    return ((data ?? []) as Array<{ day: string; payload: RawOverview }>).map((row) => {
      const { revenue } = computeRevenue(row.payload);
      return {
        day: row.day,
        revenue,
        merchants: Number(row.payload.merchants.total ?? 0),
        subscribers: revenue.reduce((sum, item) => sum + item.subscribers, 0),
      };
    });
  }

  async captureSnapshot(): Promise<void> {
    const { error } = await this.db.rpc('admin_capture_snapshot');
    if (error) throw new DatabaseError('admin_capture_snapshot', error);
  }

  async merchantsCsv(): Promise<string> {
    const rows = await this.merchants();
    return toCsv(
      ['Boutique', 'Type', 'Pays', 'Devise', 'E-mail', 'Offre', 'Abonnement', 'Créée le', 'Abonnée le', 'Résiliée le',
        'WhatsApp', 'Instagram', 'Uber Direct', 'Paiements', 'Produits', 'Clients', 'Commandes (total)',
        'Commandes (30 j)', 'Volume encaissé (total)', 'Volume encaissé (30 j)', 'Commissions (total)',
        'Commissions (30 j)', 'Dernière commande'],
      rows.map((m) => [
        m.name, m.vertical, m.country, m.currency, m.contact_email, m.plan, m.subscription_status,
        m.created_at?.slice(0, 10), m.subscribed_at?.slice(0, 10), m.canceled_at?.slice(0, 10),
        m.has_whatsapp, m.has_instagram, m.has_delivery, m.has_payments, m.products, m.customers,
        m.orders_total, m.orders_30d, centsToDecimal(m.gmv_total), centsToDecimal(m.gmv_30d),
        centsToDecimal(m.fees_total), centsToDecimal(m.fees_30d), m.last_order_at?.slice(0, 10),
      ]),
    );
  }

  /**
   * Commandes de toute la plateforme, sans donnée personnelle des clients finaux
   * (ni nom, ni adresse, ni téléphone) : le fichier peut être partagé avec un tiers.
   */
  async ordersCsv(limit = 20_000): Promise<string> {
    const rows: Array<Record<string, unknown>> = [];
    const pageSize = 1000;
    for (let from = 0; from < limit; from += pageSize) {
      const { data, error } = await this.db
        .from('orders')
        .select(
          'order_number, status, channel, currency, subtotal_cents, delivery_fee_cents, total_cents, application_fee_cents, created_at, paid_at, delivered_at, merchants(name, country)',
        )
        .order('created_at', { ascending: false })
        .range(from, from + pageSize - 1);
      if (error) throw new DatabaseError('orders.export', error);
      rows.push(...((data ?? []) as Array<Record<string, unknown>>));
      if (!data || data.length < pageSize) break;
    }
    return toCsv(
      ['Boutique', 'Pays', 'N° commande', 'Statut', 'Canal', 'Devise', 'Panier', 'Livraison', 'Total',
        'Commission', 'Créée le', 'Payée le', 'Livrée le'],
      rows.map((o) => {
        const merchant = o.merchants as { name?: string; country?: string } | null;
        return [
          merchant?.name ?? '', merchant?.country ?? '', o.order_number as number, o.status as string,
          o.channel as string, o.currency as string, centsToDecimal(o.subtotal_cents as number),
          centsToDecimal(o.delivery_fee_cents as number), centsToDecimal(o.total_cents as number),
          centsToDecimal(o.application_fee_cents as number), (o.created_at as string | null) ?? '',
          (o.paid_at as string | null) ?? '', (o.delivered_at as string | null) ?? '',
        ];
      }),
    );
  }
}
