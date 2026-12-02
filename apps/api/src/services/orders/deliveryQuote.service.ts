import { ConfigurationError } from '../../lib/errors.js';
import type { ConversationsRepository } from '../../repositories/conversations.repository.js';
import type {
  ConversationRow,
  MerchantRow,
  StoredQuote,
} from '../../types/database.js';
import type { UberDirectService } from '../uber/uberDirect.service.js';

/** Marge en dessous de laquelle un devis est considéré comme trop proche de son expiration. */
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

export function sameAddress(a: string, b: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[\s,.;]+/g, ' ').trim();
  return normalize(a) === normalize(b);
}

export interface DeliveryQuoteServiceDeps {
  uber: Pick<UberDirectService, 'createDeliveryQuote'>;
  conversations: Pick<ConversationsRepository, 'update'>;
  now?: () => Date;
}

/** Devis de livraison d'un fil de discussion : appel Uber + mémorisation pour le checkout. */
export class DeliveryQuoteService {
  constructor(private readonly deps: DeliveryQuoteServiceDeps) {}

  /** Devis encore utilisable pour cette adresse, s'il y en a un. */
  reusableQuote(conversation: ConversationRow, address: string): StoredQuote | null {
    const quote = conversation.context?.lastQuote;
    if (!quote || !sameAddress(quote.address, address)) return null;
    const now = (this.deps.now?.() ?? new Date()).getTime();
    return new Date(quote.expiresAt).getTime() - now > EXPIRY_MARGIN_MS ? quote : null;
  }

  async quoteForConversation(
    context: { merchant: MerchantRow; conversation: ConversationRow },
    dropoffAddress: string,
    manifestTotalValueCents?: number,
  ): Promise<StoredQuote> {
    const { merchant, conversation } = context;
    if (!merchant.pickup_address) {
      throw new ConfigurationError(`Adresse de retrait manquante pour le commerçant ${merchant.id}`);
    }

    const now = this.deps.now?.() ?? new Date();
    const quote = await this.deps.uber.createDeliveryQuote(merchant.id, {
      pickup: {
        address: merchant.pickup_address,
        latitude: merchant.pickup_latitude,
        longitude: merchant.pickup_longitude,
      },
      dropoff: { address: dropoffAddress },
      pickupReadyAt: new Date(now.getTime() + merchant.prep_time_minutes * 60_000),
      ...(manifestTotalValueCents !== undefined && { manifestTotalValueCents }),
    });

    const stored: StoredQuote = {
      quoteId: quote.quoteId,
      feeCents: quote.feeCents,
      currency: quote.currency,
      expiresAt: quote.expiresAt,
      dropoffEta: quote.dropoffEta,
      address: dropoffAddress,
    };
    conversation.context = { ...conversation.context, lastQuote: stored };
    await this.deps.conversations.update(conversation.id, { context: conversation.context });
    return stored;
  }
}
