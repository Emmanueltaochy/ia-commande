import type Stripe from 'stripe';
import type { Logger } from '../../config/logger.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { MerchantRow } from '../../types/database.js';

export interface StripeConnectApi {
  accounts: {
    create(
      params: Stripe.AccountCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Pick<Stripe.Account, 'id'>>;
    retrieve(id: string): Promise<Pick<Stripe.Account, 'id' | 'charges_enabled' | 'payouts_enabled'>>;
  };
  accountLinks: {
    create(params: Stripe.AccountLinkCreateParams): Promise<Pick<Stripe.AccountLink, 'url'>>;
  };
}

export interface StripeConnectServiceDeps {
  stripe: StripeConnectApi;
  merchants: Pick<MerchantsRepository, 'setStripeAccount' | 'updateStripeStatus'>;
  dashboardBaseUrl: string;
  logger: Logger;
}

/** Raccordement du commerçant à Stripe Connect Express (pour encaisser ses clients). */
export class StripeConnectService {
  constructor(private readonly deps: StripeConnectServiceDeps) {}

  /**
   * Renvoie le lien vers le formulaire d'inscription hébergé par Stripe. Le compte
   * Express est créé au premier appel ; les suivants reprennent là où le commerçant
   * s'était arrêté.
   */
  async createOnboardingLink(merchant: MerchantRow): Promise<string> {
    let accountId = merchant.stripe_account_id;
    if (!accountId) {
      const account = await this.deps.stripe.accounts.create(
        {
          type: 'express',
          country: merchant.country,
          ...(merchant.contact_email && { email: merchant.contact_email }),
          business_profile: { name: merchant.name },
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          metadata: { merchant_id: merchant.id },
        },
        { idempotencyKey: `connect_account_${merchant.id}` },
      );
      accountId = account.id;
      await this.deps.merchants.setStripeAccount(merchant.id, accountId);
      this.deps.logger.info({ merchantId: merchant.id, accountId }, 'Compte Stripe Express créé');
    }

    const base = this.deps.dashboardBaseUrl.replace(/\/$/, '');
    const link = await this.deps.stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${base}/settings/payments?stripe=refresh`,
      return_url: `${base}/settings/payments?stripe=return`,
    });
    return link.url;
  }

  /** Relit l'état du compte chez Stripe (au retour du formulaire, sans attendre le webhook). */
  async syncAccountStatus(
    merchant: Pick<MerchantRow, 'stripe_account_id'>,
  ): Promise<{ connected: boolean; chargesEnabled: boolean; payoutsEnabled: boolean }> {
    if (!merchant.stripe_account_id) {
      return { connected: false, chargesEnabled: false, payoutsEnabled: false };
    }
    const account = await this.deps.stripe.accounts.retrieve(merchant.stripe_account_id);
    const status = {
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
    };
    await this.deps.merchants.updateStripeStatus(account.id, status);
    return { connected: true, ...status };
  }
}
