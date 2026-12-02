import type { Currency, MerchantPlan } from '../../types/database.js';

/** Offres auxquelles un commerçant peut souscrire seul (Multi-boutiques est sur devis). */
export type SelfServePlan = Exclude<MerchantPlan, 'multi'>;

export interface PlanTerms {
  /** Commandes payées incluses chaque mois dans l'abonnement. */
  includedOrders: number;
  /** Prix de chaque commande au-delà du forfait, en centimes. */
  overageFeeCents: Record<Currency, number>;
  /** Commission sur le panier, en points de base (150 = 1,5 %). */
  transactionFeeBps: number;
}

/** Grille tarifaire : ce que chaque offre change dans le fonctionnement du produit. */
export const PLAN_TERMS: Record<SelfServePlan, PlanTerms> = {
  starter: { includedOrders: 100, overageFeeCents: { EUR: 120, CHF: 150 }, transactionFeeBps: 150 },
  pro: { includedOrders: 300, overageFeeCents: { EUR: 90, CHF: 110 }, transactionFeeBps: 100 },
};

/** Nom de l'événement de consommation envoyé à Stripe pour chaque commande payée. */
export const PAID_ORDER_METER_EVENT = 'ctd_paid_order';

/**
 * Les tarifs vivent dans Stripe et sont retrouvés par leur « lookup key » : changer un
 * prix se fait dans Stripe, sans redéployer.
 *   ctd_<offre>_base_<devise>    abonnement mensuel
 *   ctd_<offre>_orders_<devise>  commandes à l'usage (paliers : forfait inclus puis prix unitaire)
 *   ctd_setup_<devise>           frais d'installation, facturés une fois
 */
export function priceLookupKeys(plan: SelfServePlan, currency: Currency) {
  const suffix = currency.toLowerCase();
  return {
    base: `ctd_${plan}_base_${suffix}`,
    orders: `ctd_${plan}_orders_${suffix}`,
    setup: `ctd_setup_${suffix}`,
  };
}
