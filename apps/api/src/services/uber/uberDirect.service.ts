import type { Logger } from '../../config/logger.js';
import type {
  CreateDeliveryInput,
  CreateDeliveryQuoteInput,
  Delivery,
  DeliveryQuote,
  UberDeliveryRequest,
  UberDeliveryResponse,
  UberQuoteRequest,
  UberQuoteResponse,
} from '../../types/uber.js';
import type { UberClient } from './uberClient.js';
import type { UberCredentialsResolver } from './uberCredentialsResolver.js';
import { coordinates, serializeAddress, toDelivery, toDeliveryQuote } from './uberMappers.js';

export interface UberDirectServiceOptions {
  client: UberClient;
  credentials: UberCredentialsResolver;
  logger: Logger;
  /** Sandbox : un coursier simulé fait défiler tous les statuts de la course. */
  roboCourier?: boolean;
}

export class UberDirectService {
  constructor(private readonly options: UberDirectServiceOptions) {}

  /** Devis de livraison : tarif exact et heure d'arrivée estimée. */
  async createDeliveryQuote(
    merchantId: string,
    input: CreateDeliveryQuoteInput,
  ): Promise<DeliveryQuote> {
    const credentials = await this.options.credentials.forMerchant(merchantId);

    const body: UberQuoteRequest = {
      pickup_address: serializeAddress(input.pickup.address),
      dropoff_address: serializeAddress(input.dropoff.address),
      ...coordinates('pickup', input.pickup),
      ...coordinates('dropoff', input.dropoff),
      ...(input.pickupReadyAt && { pickup_ready_dt: input.pickupReadyAt.toISOString() }),
      ...(input.manifestTotalValueCents !== undefined && {
        manifest_total_value: input.manifestTotalValueCents,
      }),
    };

    const response = await this.options.client.post<UberQuoteResponse>(
      credentials,
      '/delivery_quotes',
      body,
    );
    const quote = toDeliveryQuote(response);
    this.options.logger.info(
      { merchantId, quoteId: quote.quoteId, feeCents: quote.feeCents, currency: quote.currency },
      'Uber Direct : devis obtenu',
    );
    return quote;
  }

  /**
   * Déclenche la course. `orderId` sert de clé d'idempotence : rejouer l'appel pour la
   * même commande (webhook Stripe reçu deux fois, nouvel essai réseau) ne crée pas de
   * seconde course.
   */
  async createDelivery(merchantId: string, input: CreateDeliveryInput): Promise<Delivery> {
    const credentials = await this.options.credentials.forMerchant(merchantId);

    const body: UberDeliveryRequest = {
      ...(input.quoteId && { quote_id: input.quoteId }),
      pickup_name: input.pickup.name,
      pickup_address: serializeAddress(input.pickup.address),
      pickup_phone_number: input.pickup.phone,
      ...coordinates('pickup', input.pickup),
      ...(input.pickup.notes && { pickup_notes: input.pickup.notes }),
      dropoff_name: input.dropoff.name,
      dropoff_address: serializeAddress(input.dropoff.address),
      dropoff_phone_number: input.dropoff.phone,
      ...coordinates('dropoff', input.dropoff),
      ...(input.dropoff.notes && { dropoff_notes: input.dropoff.notes }),
      manifest_items: input.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        size: item.size ?? 'small',
        ...(item.unitPriceCents !== undefined && { price: item.unitPriceCents }),
      })),
      ...(input.manifestTotalValueCents !== undefined && {
        manifest_total_value: input.manifestTotalValueCents,
      }),
      ...(input.reference && { manifest_reference: input.reference }),
      ...(input.minAge !== undefined && {
        dropoff_verification: { identification: { min_age: input.minAge } },
        // Destinataire absent ou trop jeune : l'alcool revient en boutique.
        undeliverable_action: 'return' as const,
      }),
      external_id: input.orderId,
      idempotency_key: input.orderId,
      ...(this.options.roboCourier && {
        test_specifications: { robo_courier_specification: { mode: 'auto' as const } },
      }),
    };

    const response = await this.options.client.post<UberDeliveryResponse>(
      credentials,
      '/deliveries',
      body,
    );
    const delivery = toDelivery(response);
    this.options.logger.info(
      {
        merchantId,
        orderId: input.orderId,
        uberDeliveryId: delivery.uberDeliveryId,
        status: delivery.status,
      },
      'Uber Direct : course créée',
    );
    return delivery;
  }
}
