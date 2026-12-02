import type Stripe from 'stripe';
import type { Logger } from '../../config/logger.js';
import { AppError } from '../../lib/errors.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { MerchantRow, SubscriptionStatus } from '../../types/database.js';
import {
  PAID_ORDER_METER_EVENT,
  PLAN_TERMS,
  priceLookupKeys,
  type SelfServePlan,
} from './plans.js';

export class BillingError extends AppError {}

/** Sous-ensemble du SDK Stripe utilisé pour l'abonnement SaaS. */
export interface StripeBillingApi {
  customers: {
    create(
      params: Stripe.CustomerCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Pick<Stripe.Customer, 'id'>>;
  };
  prices: {
    list(params: Stripe.PriceListParams): Promise<{ data: Array<Pick<Stripe.Price, 'id' | 'lookup_key'>> }>;
  };
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): Promise<Pick<Stripe.Checkout.Session, 'url'>>;
    };
  };
  billingPortal: {
    sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<Pick<Stripe.BillingPortal.Session, 'url'>>;
    };
  };
  billing: {
    meterEvents: {
      create(params: Stripe.Billing.MeterEventCreateParams): Promise<unknown>;
    };
  };
}

/** État Stripe d'un abonnement -> état de l'abonnement dans le produit. */
const STATUS_MAP: Record<string, SubscriptionStatus> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  paused: 'past_due',
  canceled: 'canceled',
  incomplete_expired: 'canceled',
};

export interface SubscriptionSnapshot {
  id: string;
  status: string;
  customerId: string;
  metadata: Record<string, string>;
}

export interface BillingServiceDeps {
  stripe: StripeBillingApi;
  merchants: Pick<MerchantsRepository, 'findById' | 'findByStripeCustomerId' | 'updateBilling'>;
  dashboardBaseUrl: string;
  logger: Logger;
  now?: () => Date;
}

/**
 * Abonnement du commerçant à Click-to-Deliver (à ne pas confondre avec l'encaissement
 * de SES clients, qui passe par Stripe Connect).
 */
export class BillingService {
  constructor(private readonly deps: BillingServiceDeps) {}

  /** Lien vers la page Stripe où le commerçant souscrit une offre. */
  async createSubscriptionCheckout(merchant: MerchantRow, plan: SelfServePlan): Promise<string> {
    const customerId = await this.ensureCustomer(merchant);
    const keys = priceLookupKeys(plan, merchant.currency);
    const { data: prices } = await this.deps.stripe.prices.list({
      lookup_keys: Object.values(keys),
      active: true,
      limit: 10,
    });
    const priceId = (key: string) => prices.find((price) => price.lookup_key === key)?.id;
    const base = priceId(keys.base);
    const orders = priceId(keys.orders);
    const setup = priceId(keys.setup);
    if (!base || !orders) {
      this.deps.logger.error({ plan, currency: merchant.currency, keys }, 'Tarifs Stripe introuvables');
      throw new BillingError(
        'Cette offre n’est pas encore disponible à la souscription. Contactez-nous.',
        503,
        'plan_not_configured',
      );
    }

    const baseUrl = this.deps.dashboardBaseUrl.replace(/\/$/, '');
    const session = await this.deps.stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [
        { price: base, quantity: 1 },
        // Prix à l'usage : Stripe compte les commandes payées, sans quantité fixée ici.
        { price: orders },
        // Frais d'installation, ajoutés à la première facture. Un code promo peut les offrir.
        ...(setup ? [{ price: setup, quantity: 1 }] : []),
      ],
      allow_promotion_codes: true,
      subscription_data: { metadata: { merchant_id: merchant.id, plan } },
      metadata: { merchant_id: merchant.id, plan },
      success_url: `${baseUrl}/settings/billing?subscription=success`,
      cancel_url: `${baseUrl}/settings/billing?subscription=canceled`,
      locale: 'fr',
    });
    if (!session.url) throw new BillingError('Stripe n’a pas renvoyé de page de souscription.', 502, 'stripe_error');
    return session.url;
  }

  /** Lien vers l'espace Stripe où le commerçant gère carte, factures et résiliation. */
  async createPortalLink(merchant: MerchantRow): Promise<string> {
    if (!merchant.stripe_customer_id) {
      throw new BillingError('Aucun abonnement à gérer pour le moment.', 409, 'no_subscription');
    }
    const session = await this.deps.stripe.billingPortal.sessions.create({
      customer: merchant.stripe_customer_id,
      return_url: `${this.deps.dashboardBaseUrl.replace(/\/$/, '')}/settings/billing`,
    });
    return session.url;
  }

  /**
   * Webhooks `customer.subscription.*` : l'offre et ses conditions (forfait, prix au-delà,
   * commission) sont recopiées sur la boutique, où le reste du produit les lit.
   */
  async syncSubscription(subscription: SubscriptionSnapshot): Promise<void> {
    const { logger } = this.deps;
    const merchant =
      (subscription.metadata.merchant_id &&
        (await this.deps.merchants.findById(subscription.metadata.merchant_id))) ||
      (await this.deps.merchants.findByStripeCustomerId(subscription.customerId));
    if (!merchant) {
      logger.warn({ subscriptionId: subscription.id }, 'Abonnement Stripe sans boutique correspondante');
      return;
    }
    const status = STATUS_MAP[subscription.status];
    if (!status) return; // « incomplete » : la souscription n'est pas encore confirmée

    // Un ancien abonnement résilié ne doit pas écraser celui qui l'a remplacé.
    if (
      status === 'canceled' &&
      merchant.stripe_subscription_id &&
      merchant.stripe_subscription_id !== subscription.id
    ) {
      return;
    }

    const plan = subscription.metadata.plan;
    const nowIso = (this.deps.now?.() ?? new Date()).toISOString();
    const wasSubscribed = merchant.subscription_status === 'active' || merchant.subscription_status === 'past_due';
    const terms = plan === 'starter' || plan === 'pro' ? PLAN_TERMS[plan] : null;
    await this.deps.merchants.updateBilling(merchant.id, {
      subscription_status: status,
      stripe_customer_id: subscription.customerId,
      stripe_subscription_id: subscription.id,
      // Dates suivies pour mesurer l'attrition dans l'espace admin.
      ...(status === 'active' && !wasSubscribed && { subscribed_at: nowIso, canceled_at: null }),
      ...(status === 'canceled' && merchant.subscription_status !== 'canceled' && { canceled_at: nowIso }),
      ...(terms &&
        (plan === 'starter' || plan === 'pro') && {
          plan,
          included_orders: terms.includedOrders,
          overage_fee_cents: terms.overageFeeCents[merchant.currency],
          transaction_fee_bps: terms.transactionFeeBps,
        }),
    });
    logger.info({ merchantId: merchant.id, plan, status }, 'Abonnement synchronisé');
  }

  /**
   * Déclare à Stripe une commande payée, pour la facturation à l'usage. L'identifiant de
   * la commande rend l'envoi idempotent : la déclarer deux fois ne la compte qu'une fois.
   * Ne lève jamais d'erreur : un comptage raté ne doit pas bloquer une livraison.
   */
  async reportPaidOrder(merchant: Pick<MerchantRow, 'id' | 'stripe_customer_id'>, orderId: string): Promise<void> {
    if (!merchant.stripe_customer_id) return; // période d'essai : rien à facturer
    try {
      await this.deps.stripe.billing.meterEvents.create({
        event_name: PAID_ORDER_METER_EVENT,
        identifier: `order_${orderId}`,
        payload: { stripe_customer_id: merchant.stripe_customer_id, value: '1' },
      });
    } catch (error) {
      this.deps.logger.error({ err: error, merchantId: merchant.id, orderId }, 'Commande non déclarée à la facturation');
    }
  }

  private async ensureCustomer(merchant: MerchantRow): Promise<string> {
    if (merchant.stripe_customer_id) return merchant.stripe_customer_id;
    const customer = await this.deps.stripe.customers.create(
      {
        name: merchant.name,
        ...(merchant.contact_email && { email: merchant.contact_email }),
        metadata: { merchant_id: merchant.id },
      },
      { idempotencyKey: `billing_customer_${merchant.id}` },
    );
    await this.deps.merchants.updateBilling(merchant.id, { stripe_customer_id: customer.id });
    return customer.id;
  }
}
