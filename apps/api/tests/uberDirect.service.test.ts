import { describe, expect, it, vi } from 'vitest';
import { UberClient } from '../src/services/uber/uberClient.js';
import type { UberCredentialsResolver } from '../src/services/uber/uberCredentialsResolver.js';
import { UberDirectService } from '../src/services/uber/uberDirect.service.js';
import { UberTokenProvider } from '../src/services/uber/uberTokenProvider.js';
import { credentials, jsonResponse, silentLogger } from './helpers.js';

const QUOTE = {
  kind: 'delivery_quote',
  id: 'dqt_1',
  created: '2026-12-02T12:00:00Z',
  expires: '2026-12-02T12:15:00Z',
  fee: 890,
  currency: 'eur',
  currency_type: 'EUR',
  dropoff_eta: '2026-12-02T12:38:00Z',
  duration: 38,
  pickup_duration: 12,
};

const DELIVERY = {
  id: 'del_1',
  quote_id: 'dqt_1',
  status: 'pending',
  fee: 890,
  currency: 'eur',
  tracking_url: 'https://track.test/del_1',
  courier: null,
  pickup_eta: '2026-12-02T12:12:00Z',
  dropoff_eta: '2026-12-02T12:38:00Z',
};

/** Simule Uber : route d'auth + route API, avec une file de réponses pour l'API. */
function setup(apiResponses: Array<() => Response>, options: { roboCourier?: boolean } = {}) {
  let tokenCount = 0;
  const apiCalls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    if (url === 'https://auth.test/token') {
      tokenCount += 1;
      return jsonResponse({ access_token: `token_${tokenCount}`, expires_in: 3600 });
    }
    apiCalls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string),
    });
    const next = apiResponses.shift();
    if (!next) throw new Error('appel API inattendu');
    return next();
  });
  const tokenProvider = new UberTokenProvider({
    authUrl: 'https://auth.test/token',
    scope: 'eats.deliveries',
    logger: silentLogger,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  const client = new UberClient({
    apiBaseUrl: 'https://api.test/v1',
    tokenProvider,
    logger: silentLogger,
    fetchFn: fetchFn as unknown as typeof fetch,
    sleep: async () => {},
  });
  const service = new UberDirectService({
    client,
    credentials: { forMerchant: async () => credentials } as unknown as UberCredentialsResolver,
    logger: silentLogger,
    roboCourier: options.roboCourier,
  });
  return { service, apiCalls, tokenCount: () => tokenCount };
}

const pickup = { address: 'Rue du Rhône 1, 1204 Genève', latitude: 46.2, longitude: 6.14 };
const dropoff = { address: 'Rue de Carouge 10, 1205 Genève' };

describe('UberDirectService.createDeliveryQuote', () => {
  it('appelle delivery_quotes et normalise la réponse', async () => {
    const { service, apiCalls } = setup([() => jsonResponse(QUOTE)]);
    const quote = await service.createDeliveryQuote('m1', {
      pickup,
      dropoff,
      manifestTotalValueCents: 4500,
    });

    expect(quote).toEqual({
      quoteId: 'dqt_1',
      feeCents: 890,
      currency: 'EUR',
      expiresAt: '2026-12-02T12:15:00Z',
      dropoffEta: '2026-12-02T12:38:00Z',
      durationMinutes: 38,
      pickupDurationMinutes: 12,
    });
    expect(apiCalls[0]!.url).toBe('https://api.test/v1/customers/cus_1/delivery_quotes');
    expect(apiCalls[0]!.headers.Authorization).toBe('Bearer token_1');
    expect(apiCalls[0]!.body).toEqual({
      pickup_address: 'Rue du Rhône 1, 1204 Genève',
      dropoff_address: 'Rue de Carouge 10, 1205 Genève',
      pickup_latitude: 46.2,
      pickup_longitude: 6.14,
      manifest_total_value: 4500,
    });
  });

  it('sérialise une adresse structurée en chaîne JSON', async () => {
    const { service, apiCalls } = setup([() => jsonResponse(QUOTE)]);
    const address = { street_address: ['1 rue de Rivoli'], city: 'Paris', zip_code: '75001', country: 'FR' };
    await service.createDeliveryQuote('m1', { pickup: { address }, dropoff });
    expect(JSON.parse(apiCalls[0]!.body.pickup_address)).toEqual(address);
  });

  it("expose le code d'erreur Uber sans réessayer une erreur client", async () => {
    const { service, apiCalls } = setup([
      () => jsonResponse({ kind: 'error', code: 'address_undeliverable', message: 'Too far' }, 400),
    ]);
    await expect(service.createDeliveryQuote('m1', { pickup, dropoff })).rejects.toMatchObject({
      uberCode: 'address_undeliverable',
      httpStatus: 400,
      retryable: false,
    });
    expect(apiCalls).toHaveLength(1);
  });

  it('redemande un jeton une fois sur 401 puis rejoue la requête', async () => {
    const { service, apiCalls, tokenCount } = setup([
      () => jsonResponse({ code: 'unauthorized' }, 401),
      () => jsonResponse(QUOTE),
    ]);
    await service.createDeliveryQuote('m1', { pickup, dropoff });
    expect(tokenCount()).toBe(2);
    expect(apiCalls[1]!.headers.Authorization).toBe('Bearer token_2');
  });

  it('réessaie sur 5xx puis abandonne après 2 nouveaux essais', async () => {
    const fail = () => jsonResponse({ code: 'unknown_location' }, 503);
    const ok = setup([fail, () => jsonResponse(QUOTE)]);
    await expect(ok.service.createDeliveryQuote('m1', { pickup, dropoff })).resolves.toBeDefined();

    const ko = setup([fail, fail, fail]);
    await expect(ko.service.createDeliveryQuote('m1', { pickup, dropoff })).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(ko.apiCalls).toHaveLength(3);
  });

  it('refuse une devise non prise en charge', async () => {
    const { service } = setup([() => jsonResponse({ ...QUOTE, currency: 'usd', currency_type: 'USD' })]);
    await expect(service.createDeliveryQuote('m1', { pickup, dropoff })).rejects.toMatchObject({
      uberCode: 'unsupported_currency',
    });
  });
});

describe('UberDirectService.createDelivery', () => {
  const input = {
    orderId: 'order-uuid-1',
    reference: 'Commande n°42',
    quoteId: 'dqt_1',
    pickup: { ...pickup, name: 'Cave A', phone: '+41220000000', notes: 'Sonner au comptoir' },
    dropoff: { ...dropoff, name: 'Léa Martin', phone: '+41790000000', notes: 'Code 1234' },
    items: [{ name: 'Chasselas 2023', quantity: 2, unitPriceCents: 2400 }],
    manifestTotalValueCents: 4800,
  };

  it('crée la course avec la commande comme clé d’idempotence', async () => {
    const { service, apiCalls } = setup([() => jsonResponse(DELIVERY)]);
    const delivery = await service.createDelivery('m1', input);

    expect(apiCalls[0]!.url).toBe('https://api.test/v1/customers/cus_1/deliveries');
    expect(apiCalls[0]!.body).toEqual({
      quote_id: 'dqt_1',
      pickup_name: 'Cave A',
      pickup_address: 'Rue du Rhône 1, 1204 Genève',
      pickup_phone_number: '+41220000000',
      pickup_latitude: 46.2,
      pickup_longitude: 6.14,
      pickup_notes: 'Sonner au comptoir',
      dropoff_name: 'Léa Martin',
      dropoff_address: 'Rue de Carouge 10, 1205 Genève',
      dropoff_phone_number: '+41790000000',
      dropoff_notes: 'Code 1234',
      manifest_items: [{ name: 'Chasselas 2023', quantity: 2, size: 'small', price: 2400 }],
      manifest_total_value: 4800,
      manifest_reference: 'Commande n°42',
      external_id: 'order-uuid-1',
      idempotency_key: 'order-uuid-1',
    });
    expect(delivery).toMatchObject({
      uberDeliveryId: 'del_1',
      status: 'pending',
      feeCents: 890,
      currency: 'EUR',
      trackingUrl: 'https://track.test/del_1',
      courierName: null,
    });
  });

  it("exige une vérification d'âge et le retour en boutique pour l'alcool", async () => {
    const { service, apiCalls } = setup([() => jsonResponse(DELIVERY)]);
    await service.createDelivery('m1', { ...input, minAge: 18 });
    expect(apiCalls[0]!.body.dropoff_verification).toEqual({ identification: { min_age: 18 } });
    expect(apiCalls[0]!.body.undeliverable_action).toBe('return');
  });

  it('active le coursier simulé uniquement si demandé', async () => {
    const off = setup([() => jsonResponse(DELIVERY)]);
    await off.service.createDelivery('m1', input);
    expect(off.apiCalls[0]!.body.test_specifications).toBeUndefined();

    const on = setup([() => jsonResponse(DELIVERY)], { roboCourier: true });
    await on.service.createDelivery('m1', input);
    expect(on.apiCalls[0]!.body.test_specifications).toEqual({
      robo_courier_specification: { mode: 'auto' },
    });
  });
});
