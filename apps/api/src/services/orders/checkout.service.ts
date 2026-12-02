import type { Logger } from '../../config/logger.js';
import { normalizePhone } from '../../lib/format.js';
import { isShopOpen } from '../../lib/openingHours.js';
import type { ConversationsRepository } from '../../repositories/conversations.repository.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { OrdersRepository } from '../../repositories/orders.repository.js';
import type { ProductsRepository } from '../../repositories/products.repository.js';
import type {
  ConversationRow,
  CustomerRow,
  MerchantRow,
  OrderItem,
  OrderRow,
  StoredQuote,
} from '../../types/database.js';
import type { DeliveryQuoteService } from './deliveryQuote.service.js';

export interface CheckoutSession {
  sessionId: string;
  url: string;
  expiresAt: string | null;
}

/**
 * Création de la page de paiement. L'implémentation Stripe Connect arrive à l'étape 4 ;
 * d'ici là, `UnavailableCheckoutProvider` fait répondre à l'agent que le paiement est
 * indisponible.
 */
export interface CheckoutProvider {
  createCheckoutSession(input: { order: OrderRow; merchant: MerchantRow }): Promise<CheckoutSession>;
}

export class CheckoutUnavailableError extends Error {}

export class UnavailableCheckoutProvider implements CheckoutProvider {
  async createCheckoutSession(): Promise<CheckoutSession> {
    throw new CheckoutUnavailableError('Aucun fournisseur de paiement configuré');
  }
}

export interface CheckoutRequest {
  items: Array<{ productId: string; quantity: number }>;
  dropoffAddress: string;
  recipientName: string;
  recipientPhone: string | null;
  dropoffNotes: string | null;
  ageConfirmed: boolean;
}

export type CheckoutResult =
  | { status: 'created'; order: OrderRow; checkoutUrl: string; checkoutExpiresAt: string | null }
  | {
      status: 'products_unavailable';
      problems: Array<{ product_id: string; name: string | null; reason: string }>;
    }
  | { status: 'age_confirmation_required' }
  | { status: 'phone_required' }
  | { status: 'shop_closed' }
  | { status: 'delivery_fee_changed'; quote: StoredQuote; totalCents: number }
  | { status: 'payment_unavailable' };

export interface CheckoutServiceDeps {
  products: Pick<ProductsRepository, 'findByIds'>;
  orders: Pick<OrdersRepository, 'create' | 'attachCheckout' | 'cancelUnpaid'>;
  customers: Pick<CustomersRepository, 'saveDeliveryDetails'>;
  conversations: Pick<ConversationsRepository, 'update'>;
  quotes: Pick<DeliveryQuoteService, 'reusableQuote' | 'quoteForConversation'>;
  provider: CheckoutProvider;
  logger: Logger;
  now?: () => Date;
}

/**
 * Transforme le panier annoncé par l'agent en commande payable.
 * Rien de ce que dit le modèle n'est cru sur parole : prix, stock, devise et frais de
 * livraison sont relus en base ou chez Uber.
 */
export class CheckoutService {
  constructor(private readonly deps: CheckoutServiceDeps) {}

  async createFromConversation(
    context: { merchant: MerchantRow; customer: CustomerRow; conversation: ConversationRow },
    request: CheckoutRequest,
  ): Promise<CheckoutResult> {
    const { merchant, customer, conversation } = context;
    const { logger } = this.deps;

    // Boutique fermée : personne pour préparer la commande ni la remettre au coursier.
    if (!isShopOpen(merchant, this.deps.now?.() ?? new Date())) return { status: 'shop_closed' };

    // Le même produit cité deux fois : on additionne les quantités.
    const quantities = new Map<string, number>();
    for (const item of request.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }

    const products = await this.deps.products.findByIds(merchant.id, [...quantities.keys()]);
    const byId = new Map(products.map((product) => [product.id, product]));

    const problems: Array<{ product_id: string; name: string | null; reason: string }> = [];
    const items: OrderItem[] = [];
    let requiresAgeCheck = false;

    for (const [productId, quantity] of quantities) {
      const product = byId.get(productId);
      if (!product) {
        problems.push({ product_id: productId, name: null, reason: 'produit inconnu' });
      } else if (!product.is_available || product.currency !== merchant.currency) {
        problems.push({ product_id: productId, name: product.name, reason: 'indisponible' });
      } else if (product.stock_quantity !== null && product.stock_quantity < quantity) {
        problems.push({
          product_id: productId,
          name: product.name,
          reason:
            product.stock_quantity === 0
              ? 'rupture de stock'
              : `seulement ${product.stock_quantity} en stock`,
        });
      } else {
        requiresAgeCheck ||= product.requires_age_check;
        items.push({
          product_id: product.id,
          name: product.name,
          quantity,
          unit_price_cents: product.price_cents,
          total_cents: product.price_cents * quantity,
        });
      }
    }
    if (problems.length > 0) return { status: 'products_unavailable', problems };
    if (requiresAgeCheck && !request.ageConfirmed) return { status: 'age_confirmation_required' };

    const phone = normalizePhone(request.recipientPhone) ?? normalizePhone(customer.phone);
    if (!phone) return { status: 'phone_required' };

    const subtotalCents = items.reduce((sum, item) => sum + item.total_cents, 0);

    // Le client n'a confirmé qu'un devis précis : s'il a expiré ou si l'adresse a changé,
    // on en redemande un et on ne poursuit que si les frais sont identiques.
    let quote = this.deps.quotes.reusableQuote(conversation, request.dropoffAddress);
    if (!quote) {
      const previous = conversation.context?.lastQuote;
      quote = await this.deps.quotes.quoteForConversation(
        context,
        request.dropoffAddress,
        subtotalCents,
      );
      const sameFee =
        previous !== undefined &&
        previous.feeCents === quote.feeCents &&
        previous.currency === quote.currency;
      if (!sameFee) {
        return { status: 'delivery_fee_changed', quote, totalCents: subtotalCents + quote.feeCents };
      }
    }
    if (quote.currency !== merchant.currency) {
      logger.error(
        { merchantId: merchant.id, quote: quote.currency, merchant: merchant.currency },
        'Devise du devis Uber différente de celle du commerçant',
      );
      return { status: 'payment_unavailable' };
    }

    const order = await this.deps.orders.create({
      merchant_id: merchant.id,
      customer_id: customer.id,
      conversation_id: conversation.id,
      channel: conversation.channel,
      items,
      currency: merchant.currency,
      subtotal_cents: subtotalCents,
      delivery_fee_cents: quote.feeCents,
      total_cents: subtotalCents + quote.feeCents,
      // Commission SaaS : pourcentage du panier, hors frais de livraison.
      application_fee_cents: Math.round((subtotalCents * merchant.transaction_fee_bps) / 10_000),
      dropoff_name: request.recipientName,
      dropoff_phone: phone,
      dropoff_address: request.dropoffAddress,
      dropoff_notes: request.dropoffNotes,
      requires_age_check: requiresAgeCheck,
      uber_quote_id: quote.quoteId,
      uber_quote_expires_at: quote.expiresAt,
      estimated_dropoff_at: quote.dropoffEta,
    });

    let session: CheckoutSession;
    try {
      session = await this.deps.provider.createCheckoutSession({ order, merchant });
    } catch (error) {
      logger.error({ err: error, orderId: order.id }, 'Création du lien de paiement impossible');
      await this.deps.orders.cancelUnpaid(order.id, 'checkout_creation_failed');
      return { status: 'payment_unavailable' };
    }

    await this.deps.orders.attachCheckout(order.id, session);
    await this.deps.customers.saveDeliveryDetails(customer.id, {
      address: request.dropoffAddress,
      notes: request.dropoffNotes,
      phone,
    });
    conversation.status = 'awaiting_payment';
    await this.deps.conversations.update(conversation.id, { status: 'awaiting_payment' });

    logger.info(
      { orderId: order.id, orderNumber: order.order_number, totalCents: order.total_cents },
      'Commande créée, lien de paiement envoyé',
    );
    return {
      status: 'created',
      order,
      checkoutUrl: session.url,
      checkoutExpiresAt: session.expiresAt,
    };
  }
}
