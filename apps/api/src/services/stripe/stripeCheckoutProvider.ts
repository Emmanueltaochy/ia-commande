import type Stripe from 'stripe';
import type { MerchantRow, OrderRow } from '../../types/database.js';
import {
  CheckoutUnavailableError,
  type CheckoutProvider,
  type CheckoutSession,
} from '../orders/checkout.service.js';

/** Sous-ensemble du SDK Stripe utilisé ici (le vrai client le satisfait tel quel). */
export interface StripeCheckoutApi {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
        options?: Stripe.RequestOptions,
      ): Promise<Pick<Stripe.Checkout.Session, 'id' | 'url' | 'expires_at'>>;
    };
  };
}

export interface StripeCheckoutProviderOptions {
  stripe: StripeCheckoutApi;
  successUrl: string;
  cancelUrl: string;
  /** Durée de validité du lien, en minutes (Stripe impose entre 30 minutes et 24 heures). */
  expiresInMinutes: number;
  now?: () => Date;
}

export function buildCheckoutSessionParams(
  order: OrderRow,
  merchant: MerchantRow & { stripe_account_id: string },
  options: { successUrl: string; cancelUrl: string; expiresAt: number },
): Stripe.Checkout.SessionCreateParams {
  const currency = order.currency.toLowerCase();
  const metadata = {
    order_id: order.id,
    merchant_id: order.merchant_id,
    order_number: String(order.order_number),
  };

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = order.items.map((item) => ({
    quantity: item.quantity,
    price_data: {
      currency,
      unit_amount: item.unit_price_cents,
      product_data: { name: item.name },
    },
  }));
  if (order.delivery_fee_cents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency,
        unit_amount: order.delivery_fee_cents,
        product_data: { name: 'Livraison express par coursier' },
      },
    });
  }

  return {
    mode: 'payment',
    line_items: lineItems,
    client_reference_id: order.id,
    metadata,
    success_url: options.successUrl,
    cancel_url: options.cancelUrl,
    expires_at: options.expiresAt,
    locale: 'fr',
    payment_intent_data: {
      // Commission SaaS, prélevée sur le paiement et conservée par la plateforme.
      ...(order.application_fee_cents > 0 && {
        application_fee_amount: order.application_fee_cents,
      }),
      // Le reste (panier + frais de livraison) est reversé au commerçant.
      transfer_data: { destination: merchant.stripe_account_id },
      // Le commerçant est le vendeur : son nom figure sur le relevé du client et les
      // fonds sont réglés dans son pays (nécessaire pour un commerçant suisse en CHF).
      on_behalf_of: merchant.stripe_account_id,
      description: `${merchant.name} — commande n°${order.order_number}`,
      metadata,
    },
  };
}

/** Lien de paiement Stripe Checkout pour une commande, en Connect « destination charge ». */
export class StripeCheckoutProvider implements CheckoutProvider {
  constructor(private readonly options: StripeCheckoutProviderOptions) {}

  async createCheckoutSession(input: {
    order: OrderRow;
    merchant: MerchantRow;
  }): Promise<CheckoutSession> {
    const { order, merchant } = input;
    if (!merchant.stripe_account_id || !merchant.stripe_charges_enabled) {
      throw new CheckoutUnavailableError(
        `Compte Stripe du commerçant ${merchant.id} absent ou non activé`,
      );
    }

    const now = this.options.now?.() ?? new Date();
    const minutes = Math.min(Math.max(this.options.expiresInMinutes, 30), 24 * 60);
    // +30 s : Stripe refuse une expiration à moins de 30 minutes, à la seconde près.
    const expiresAt = Math.floor(now.getTime() / 1000) + minutes * 60 + 30;

    const session = await this.options.stripe.checkout.sessions.create(
      buildCheckoutSessionParams(
        order,
        { ...merchant, stripe_account_id: merchant.stripe_account_id },
        { successUrl: this.options.successUrl, cancelUrl: this.options.cancelUrl, expiresAt },
      ),
      // Un nouvel essai réseau ne crée pas une seconde session pour la même commande.
      { idempotencyKey: `checkout_${order.id}` },
    );
    if (!session.url) {
      throw new CheckoutUnavailableError('Stripe a renvoyé une session sans URL');
    }
    return {
      sessionId: session.id,
      url: session.url,
      expiresAt: new Date(session.expires_at * 1000).toISOString(),
    };
  }
}
