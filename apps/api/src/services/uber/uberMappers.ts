import { UberDirectError } from '../../lib/errors.js';
import type { Currency, DeliveryStatus } from '../../types/database.js';
import type {
  Delivery,
  DeliveryLocation,
  DeliveryQuote,
  UberDeliveryResponse,
  UberQuoteResponse,
} from '../../types/uber.js';

const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'pending',
  'pickup',
  'pickup_complete',
  'dropoff',
  'delivered',
  'canceled',
  'returned',
];

/** Ordre de progression normal d'une course ; `canceled` et `returned` sont terminaux. */
const STATUS_RANK: Record<DeliveryStatus, number> = {
  pending: 0,
  pickup: 1,
  pickup_complete: 2,
  dropoff: 3,
  delivered: 4,
  canceled: 5,
  returned: 5,
};

export function parseDeliveryStatus(value: unknown): DeliveryStatus | null {
  return DELIVERY_STATUSES.includes(value as DeliveryStatus) ? (value as DeliveryStatus) : null;
}

/**
 * Les webhooks peuvent arriver dans le désordre : on n'applique un statut que s'il fait
 * avancer la course (jamais de retour de `delivered` vers `dropoff`, par exemple).
 */
export function isStatusProgression(current: DeliveryStatus, next: DeliveryStatus): boolean {
  if (current === next) return false;
  if (STATUS_RANK[current] >= STATUS_RANK.delivered) return false;
  return STATUS_RANK[next] > STATUS_RANK[current];
}

export function parseCurrency(value: string | undefined | null): Currency | null {
  const upper = value?.toUpperCase();
  return upper === 'EUR' || upper === 'CHF' ? upper : null;
}

/** Uber attend une chaîne : adresse en clair telle quelle, adresse structurée en JSON. */
export function serializeAddress(address: DeliveryLocation['address']): string {
  return typeof address === 'string' ? address : JSON.stringify(address);
}

export function coordinates<P extends 'pickup' | 'dropoff'>(
  prefix: P,
  location: DeliveryLocation,
): Partial<Record<`${P}_latitude` | `${P}_longitude`, number>> {
  if (typeof location.latitude !== 'number' || typeof location.longitude !== 'number') {
    return {};
  }
  return {
    [`${prefix}_latitude`]: location.latitude,
    [`${prefix}_longitude`]: location.longitude,
  } as Partial<Record<`${P}_latitude` | `${P}_longitude`, number>>;
}

export function toDeliveryQuote(response: UberQuoteResponse): DeliveryQuote {
  const currency = parseCurrency(response.currency_type ?? response.currency);
  if (!currency) {
    throw new UberDirectError(
      `Devise de devis non prise en charge : ${response.currency_type ?? response.currency}`,
      200,
      'unsupported_currency',
    );
  }
  return {
    quoteId: response.id,
    feeCents: response.fee,
    currency,
    expiresAt: response.expires,
    dropoffEta: response.dropoff_eta,
    durationMinutes: response.duration,
    pickupDurationMinutes: response.pickup_duration,
  };
}

export function toDelivery(response: UberDeliveryResponse): Delivery {
  return {
    uberDeliveryId: response.id,
    quoteId: response.quote_id ?? null,
    // Statut inconnu (nouveauté côté Uber) : on reste prudent plutôt que d'échouer.
    status: parseDeliveryStatus(response.status) ?? 'pending',
    feeCents: typeof response.fee === 'number' ? response.fee : null,
    currency: parseCurrency(response.currency),
    trackingUrl: response.tracking_url ?? null,
    courierName: response.courier?.name ?? null,
    courierPhone: response.courier?.phone_number ?? null,
    courierVehicleType: response.courier?.vehicle_type ?? null,
    pickupEta: response.pickup_eta ?? null,
    dropoffEta: response.dropoff_eta ?? null,
    raw: response,
  };
}
