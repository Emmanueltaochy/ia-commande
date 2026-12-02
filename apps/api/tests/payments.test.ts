import request from 'supertest';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { ConfigurationError, UberDirectError } from '../src/lib/errors.js';
import type { WebhookClaim } from '../src/repositories/webhookEvents.repository.js';
import { CheckoutUnavailableError } from '../src/services/orders/checkout.service.js';
import { OrderFulfillmentService } from '../src/services/orders/orderFulfillment.service.js';
import { StripeCheckoutProvider } from '../src/services/stripe/stripeCheckoutProvider.js';
import { StripeConnectService } from '../src/services/stripe/stripeConnect.service.js';
import type { DeliveryRow, MerchantRow, OrderRow } from '../src/types/database.js';
import type { Delivery } from '../src/types/uber.js';
import {
  createConnectEventHandlers,
  createPlatformEventHandlers,
  createStripeWebhookHandler,
} from '../src/webhooks/stripe.webhook.js';
import { FakeOrders, merchant, PRODUCT_WINE } from './fakes.js';
import { silentLogger } from './helpers.js';

const NOW = new Date('2026-12-02T17:00:00Z');

async function seedOrder(orders: FakeOrders, overrides: Partial<OrderRow> = {}): Promise<OrderRow> {
  const order = await orders.create({
    merchant_id: 'm1',
    customer_id: 'c1',
    conversation_id: 'conv1',
    channel: 'whatsapp',
    items: [
      { product_id: PRODUCT_WINE, name: 'Chasselas de Lavaux 2023', quantity: 2, unit_price_cents: 2400, total_cents: 4800 },
    ],
    currency: 'CHF',
    subtotal_cents: 4800,
    delivery_fee_cents: 900,
    total_cents: 5700,
    application_fee_cents: 48,
    dropoff_name: 'Léa Martin',
    dropoff_phone: '+41790000000',
    dropoff_address: 'Rue de Carouge 10, 1205 Genève',
    dropoff_notes: 'Code 1234',
    requires_age_check: true,
    uber_quote_id: 'dqt_1',
    uber_quote_expires_at: '2026-12-02T17:15:00Z',
    estimated_dropoff_at: '2026-12-02T17:38:00Z',
  });
  Object.assign(order, { stripe_checkout_session_id: 'cs_1', ...overrides });
  return order;
}

describe('StripeCheckoutProvider', () => {
  function setup() {
    const create = vi.fn(async () => ({
      id: 'cs_test_1',
      url: 'https://checkout.stripe.test/cs_test_1',
      expires_at: 1_796_231_430,
    }));
    const provider = new StripeCheckoutProvider({
      stripe: { checkout: { sessions: { create } } },
      successUrl: 'https://app.test/pay/success',
      cancelUrl: 'https://app.test/pay/cancel',
      expiresInMinutes: 30,
      now: () => NOW,
    });
    return { provider, create };
  }

  it('crée une session : produits + livraison, commission et reversement au commerçant', async () => {
    const { provider, create } = setup();
    const order = await seedOrder(new FakeOrders());
    const session = await provider.createCheckoutSession({ order, merchant: merchant() });

    expect(session).toEqual({
      sessionId: 'cs_test_1',
      url: 'https://checkout.stripe.test/cs_test_1',
      expiresAt: new Date(1_796_231_430_000).toISOString(),
    });
    const [params, options] = create.mock.calls[0] as unknown as [Stripe.Checkout.SessionCreateParams, Stripe.RequestOptions];
    expect(options).toEqual({ idempotencyKey: 'checkout_order_1' });
    expect(params).toEqual({
      mode: 'payment',
      line_items: [
        { quantity: 2, price_data: { currency: 'chf', unit_amount: 2400, product_data: { name: 'Chasselas de Lavaux 2023' } } },
        { quantity: 1, price_data: { currency: 'chf', unit_amount: 900, product_data: { name: 'Livraison express par coursier' } } },
      ],
      client_reference_id: 'order_1',
      metadata: { order_id: 'order_1', merchant_id: 'm1', order_number: '1' },
      success_url: 'https://app.test/pay/success',
      cancel_url: 'https://app.test/pay/cancel',
      expires_at: Math.floor(NOW.getTime() / 1000) + 30 * 60 + 30,
      locale: 'fr',
      payment_intent_data: {
        application_fee_amount: 48,
        transfer_data: { destination: 'acct_1' },
        on_behalf_of: 'acct_1',
        description: 'Cave du Lac — commande n°1',
        metadata: { order_id: 'order_1', merchant_id: 'm1', order_number: '1' },
      },
    });
    // La somme des lignes est exactement le total de la commande.
    const sum = params.line_items!.reduce((total, line) => total + line.price_data!.unit_amount! * line.quantity!, 0);
    expect(sum).toBe(order.total_cents);
  });

  it('refuse un commerçant sans compte Stripe activé, sans appeler Stripe', async () => {
    const { provider, create } = setup();
    const order = await seedOrder(new FakeOrders());
    for (const m of [merchant({ stripe_account_id: null }), merchant({ stripe_charges_enabled: false })]) {
      await expect(provider.createCheckoutSession({ order, merchant: m })).rejects.toBeInstanceOf(
        CheckoutUnavailableError,
      );
    }
    expect(create).not.toHaveBeenCalled();
  });
});

function fulfillmentSetup(orderOverrides: Partial<OrderRow> = {}) {
  const orders = new FakeOrders();
  const m = merchant();
  const deliveries: DeliveryRow[] = [];
  const uberDelivery: Delivery = {
    uberDeliveryId: 'del_1', quoteId: 'dqt_1', status: 'pending', feeCents: 900, currency: 'CHF',
    trackingUrl: 'https://track.test/del_1', courierName: null, courierPhone: null,
    courierVehicleType: null, pickupEta: null, dropoffEta: '2026-12-02T17:40:00Z', raw: { id: 'del_1', status: 'pending' },
  };
  const uber = { createDelivery: vi.fn(async () => uberDelivery) };
  const messenger = {
    sendAboutOrder: vi.fn(async (_order: OrderRow, _merchant: MerchantRow, _text: string) => true),
  };
  const markPaid = vi.fn(async (id: string, paymentIntentId: string | null) => {
    const row = (await orders.findById(id))!;
    if (row.status !== 'awaiting_payment') return false;
    row.status = 'paid';
    row.stripe_payment_intent_id = paymentIntentId;
    return true;
  });

  const service = new OrderFulfillmentService({
    orders: {
      findById: (id) => orders.findById(id),
      markPaid,
      setStatus: async (id, status) => void ((await orders.findById(id))!.status = status),
      cancelUnpaid: (id, reason) => orders.cancelUnpaid(id, reason),
    },
    merchants: { findById: async () => m },
    deliveries: {
      findLatestByOrderId: async (orderId) => deliveries.filter((d) => d.order_id === orderId).at(-1) ?? null,
      upsertFromUber: async (orderId, merchantId, delivery) => {
        const row = {
          id: `d${deliveries.length + 1}`, order_id: orderId, merchant_id: merchantId,
          uber_delivery_id: delivery.uberDeliveryId, status: delivery.status,
          tracking_url: delivery.trackingUrl, dropoff_eta: delivery.dropoffEta,
        } as DeliveryRow;
        deliveries.push(row);
        return row;
      },
    },
    uber,
    messenger,
    logger: silentLogger,
    now: () => NOW,
  });
  const ready = seedOrder(orders, orderOverrides);
  const paid = { sessionId: 'cs_1', orderId: 'order_1', paymentStatus: 'paid', paymentIntentId: 'pi_1' };
  return { service, orders, uber, messenger, markPaid, deliveries, merchantRow: m, ready, paid };
}

describe('OrderFulfillmentService', () => {
  it('paiement reçu : commande payée, course Uber créée, client prévenu', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    await ctx.service.handleCheckoutPaid(ctx.paid);

    expect(ctx.markPaid).toHaveBeenCalledWith('order_1', 'pi_1');
    expect(ctx.uber.createDelivery).toHaveBeenCalledWith('m1', {
      orderId: 'order_1',
      reference: 'Commande n°1',
      quoteId: 'dqt_1',
      pickup: {
        name: 'Cave du Lac', address: 'Rue du Rhône 1, 1204 Genève', latitude: 46.2, longitude: 6.14,
        phone: '+41220000000', notes: null,
      },
      dropoff: { name: 'Léa Martin', address: 'Rue de Carouge 10, 1205 Genève', phone: '+41790000000', notes: 'Code 1234' },
      items: [{ name: 'Chasselas de Lavaux 2023', quantity: 2, unitPriceCents: 2400 }],
      manifestTotalValueCents: 4800,
      minAge: 18,
    });
    expect(ctx.orders.rows[0]).toMatchObject({ status: 'delivery_requested', stripe_payment_intent_id: 'pi_1' });
    expect(ctx.deliveries).toHaveLength(1);
    expect(ctx.messenger.sendAboutOrder).toHaveBeenCalledTimes(1);
    const text = ctx.messenger.sendAboutOrder.mock.calls[0]![2];
    expect(text).toContain('Paiement reçu');
    expect(text).toContain('commande n°1');
    expect(text).toContain('vers 18:40');
    expect(text).toContain('https://track.test/del_1');
  });

  it('le même paiement reçu deux fois ne crée qu’une course', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    await ctx.service.handleCheckoutPaid(ctx.paid);
    await ctx.service.handleCheckoutPaid(ctx.paid);
    expect(ctx.uber.createDelivery).toHaveBeenCalledTimes(1);
    expect(ctx.messenger.sendAboutOrder).toHaveBeenCalledTimes(1);
  });

  it('reprend après une panne survenue entre le paiement et la course', async () => {
    const ctx = fulfillmentSetup({ status: 'paid' });
    await ctx.ready;
    await ctx.service.handleCheckoutPaid(ctx.paid);
    expect(ctx.uber.createDelivery).toHaveBeenCalledTimes(1);
    expect(ctx.orders.rows[0]!.status).toBe('delivery_requested');
  });

  it('n’envoie pas le devis s’il a expiré avant le paiement', async () => {
    const ctx = fulfillmentSetup({ uber_quote_expires_at: '2026-12-02T16:59:00Z' });
    await ctx.ready;
    await ctx.service.handleCheckoutPaid(ctx.paid);
    expect((ctx.uber.createDelivery.mock.calls[0] as unknown as [string, { quoteId: string | null }])[1].quoteId).toBeNull();
  });

  it('course impossible : commande en échec de livraison et client prévenu', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    ctx.uber.createDelivery.mockRejectedValueOnce(new UberDirectError('No couriers', 400, 'couriers_busy'));
    await ctx.service.handleCheckoutPaid(ctx.paid);

    expect(ctx.orders.rows[0]!.status).toBe('delivery_failed');
    expect(ctx.deliveries).toHaveLength(0);
    const text = ctx.messenger.sendAboutOrder.mock.calls[0]![2];
    expect(text).toContain('Paiement reçu');
    expect(text).toContain("n'arrivons pas à réserver un coursier");
  });

  it('relance manuelle après un échec', async () => {
    const ctx = fulfillmentSetup({ status: 'delivery_failed' });
    await ctx.ready;
    const outcome = await ctx.service.requestDelivery('order_1');
    expect(outcome.status).toBe('requested');
    expect(ctx.orders.rows[0]!.status).toBe('delivery_requested');
    // Une seconde relance ne recrée pas de course.
    ctx.orders.rows[0]!.status = 'delivery_failed';
    expect((await ctx.service.requestDelivery('order_1')).status).toBe('already_requested');
    expect(ctx.uber.createDelivery).toHaveBeenCalledTimes(1);
  });

  it('refuse de livrer une commande non payée', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    expect(await ctx.service.requestDelivery('order_1')).toEqual({
      status: 'not_applicable',
      reason: 'order_awaiting_payment',
    });
    expect(ctx.uber.createDelivery).not.toHaveBeenCalled();
  });

  it('signale une boutique sans téléphone de retrait comme un échec de livraison', async () => {
    const ctx = fulfillmentSetup({ status: 'paid' });
    await ctx.ready;
    ctx.merchantRow.pickup_phone = null;
    const outcome = await ctx.service.requestDelivery('order_1');
    expect(outcome).toEqual({ status: 'failed', reason: new ConfigurationError('x').code });
  });

  it.each([
    ['paiement différé en attente', { paymentStatus: 'unpaid' }],
    ['session sans commande', { orderId: null }],
    ['commande inconnue', { orderId: 'order_404' }],
    ['session qui n’est pas celle de la commande', { sessionId: 'cs_autre' }],
  ])('ne fait rien : %s', async (_label, overrides) => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    await ctx.service.handleCheckoutPaid({ ...ctx.paid, ...overrides });
    expect(ctx.markPaid).not.toHaveBeenCalled();
    expect(ctx.uber.createDelivery).not.toHaveBeenCalled();
  });

  it('un message client qui ne part pas ne fait pas échouer la commande', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    ctx.messenger.sendAboutOrder.mockRejectedValueOnce(new Error('WhatsApp KO'));
    await expect(ctx.service.handleCheckoutPaid(ctx.paid)).resolves.toBeUndefined();
    expect(ctx.orders.rows[0]!.status).toBe('delivery_requested');
  });

  it('lien expiré : la commande impayée est annulée', async () => {
    const ctx = fulfillmentSetup();
    await ctx.ready;
    await ctx.service.handleCheckoutExpired('order_1');
    expect(ctx.orders.canceled).toEqual([{ id: 'order_1', reason: 'checkout_expired' }]);
  });
});

describe('Webhooks Stripe', () => {
  const SECRET = 'whsec_test';
  const stripe = new Stripe('sk_test_x');

  function setup() {
    const events = new Map<string, boolean>();
    const fulfillment = {
      handleCheckoutPaid: vi.fn(async () => {}),
      handleCheckoutExpired: vi.fn(async () => {}),
    };
    const merchants = { updateStripeStatus: vi.fn(async () => {}) };
    const webhookEvents = {
      claim: async (event: { eventId: string }): Promise<WebhookClaim> => {
        if (events.get(event.eventId)) return { outcome: 'duplicate' };
        events.set(event.eventId, false);
        return { outcome: 'process', id: event.eventId };
      },
      markProcessed: async (id: string) => void events.set(id, true),
      markFailed: async () => {},
    };
    const constructEvent = (raw: Buffer, signature: string, secret: string) =>
      stripe.webhooks.constructEvent(raw, signature, secret);
    const noop = ((_req: unknown, res: { sendStatus: (c: number) => void }) => res.sendStatus(204)) as never;
    const app = createApp({
      logger: silentLogger,
      webhooks: {
        uber: noop, whatsapp: noop, whatsappVerify: noop, instagram: noop,
        stripe: createStripeWebhookHandler({
          constructEvent, secret: SECRET, handlers: createPlatformEventHandlers(fulfillment), webhookEvents, logger: silentLogger,
        }),
        stripeConnect: createStripeWebhookHandler({
          constructEvent, secret: undefined, handlers: createConnectEventHandlers(merchants), webhookEvents, logger: silentLogger,
        }),
      },
    });
    const connectApp = createApp({
      logger: silentLogger,
      webhooks: {
        uber: noop, whatsapp: noop, whatsappVerify: noop, instagram: noop, stripe: noop,
        stripeConnect: createStripeWebhookHandler({
          constructEvent, secret: SECRET, handlers: createConnectEventHandlers(merchants), webhookEvents, logger: silentLogger,
        }),
      },
    });
    return { app, connectApp, fulfillment, merchants };
  }

  const event = (id: string, type: string, object: object) => JSON.stringify({ id, object: 'event', type, data: { object } });
  const session = { id: 'cs_1', object: 'checkout.session', payment_status: 'paid', payment_intent: 'pi_1', metadata: { order_id: 'order_1' }, client_reference_id: 'order_1' };
  const post = (app: ReturnType<typeof createApp>, path: string, payload: string, secret = SECRET) =>
    request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', stripe.webhooks.generateTestHeaderString({ payload, secret }))
      .send(payload);

  it('checkout.session.completed déclenche l’exécution de la commande', async () => {
    const ctx = setup();
    const res = await post(ctx.app, '/webhooks/stripe', event('evt_1', 'checkout.session.completed', session));
    expect(res.status).toBe(200);
    expect(ctx.fulfillment.handleCheckoutPaid).toHaveBeenCalledWith({
      sessionId: 'cs_1', orderId: 'order_1', paymentStatus: 'paid', paymentIntentId: 'pi_1',
    });
  });

  it('ne traite pas deux fois le même événement', async () => {
    const ctx = setup();
    const payload = event('evt_1', 'checkout.session.completed', session);
    await post(ctx.app, '/webhooks/stripe', payload);
    const res = await post(ctx.app, '/webhooks/stripe', payload);
    expect(res.body).toEqual({ received: true, duplicate: true });
    expect(ctx.fulfillment.handleCheckoutPaid).toHaveBeenCalledTimes(1);
  });

  it('répond 500 si le traitement échoue, puis réussit quand Stripe rejoue', async () => {
    const ctx = setup();
    const payload = event('evt_1', 'checkout.session.completed', session);
    ctx.fulfillment.handleCheckoutPaid.mockRejectedValueOnce(new Error('base indisponible'));
    expect((await post(ctx.app, '/webhooks/stripe', payload)).status).toBe(500);
    expect((await post(ctx.app, '/webhooks/stripe', payload)).body).toEqual({ received: true });
    expect(ctx.fulfillment.handleCheckoutPaid).toHaveBeenCalledTimes(2);
  });

  it('refuse une signature invalide ou un mauvais secret', async () => {
    const ctx = setup();
    const payload = event('evt_1', 'checkout.session.completed', session);
    expect((await post(ctx.app, '/webhooks/stripe', payload, 'whsec_autre')).status).toBe(400);
    const unsigned = await request(ctx.app).post('/webhooks/stripe').set('Content-Type', 'application/json').send(payload);
    expect(unsigned.status).toBe(400);
    expect(ctx.fulfillment.handleCheckoutPaid).not.toHaveBeenCalled();
  });

  it('annule la commande quand le lien expire', async () => {
    const ctx = setup();
    await post(ctx.app, '/webhooks/stripe', event('evt_2', 'checkout.session.expired', session));
    expect(ctx.fulfillment.handleCheckoutExpired).toHaveBeenCalledWith('order_1');
  });

  it('accuse réception des événements non gérés sans les traiter', async () => {
    const ctx = setup();
    const res = await post(ctx.app, '/webhooks/stripe', event('evt_3', 'charge.succeeded', {}));
    expect(res.body).toEqual({ received: true, handled: false });
  });

  it('account.updated met à jour l’état du compte du commerçant', async () => {
    const ctx = setup();
    const account = { id: 'acct_1', object: 'account', charges_enabled: true, payouts_enabled: false };
    const res = await post(ctx.connectApp, '/webhooks/stripe/connect', event('evt_4', 'account.updated', account));
    expect(res.status).toBe(200);
    expect(ctx.merchants.updateStripeStatus).toHaveBeenCalledWith('acct_1', { chargesEnabled: true, payoutsEnabled: false });
  });

  it('désactive le point d’entrée Connect tant que son secret n’est pas configuré', async () => {
    const ctx = setup();
    const res = await post(ctx.app, '/webhooks/stripe/connect', event('evt_5', 'account.updated', {}));
    expect(res.status).toBe(503);
  });
});

describe('StripeConnectService', () => {
  function setup() {
    const stripe = {
      accounts: {
        create: vi.fn(async () => ({ id: 'acct_new' })),
        retrieve: vi.fn(async () => ({ id: 'acct_1', charges_enabled: true, payouts_enabled: true })),
      },
      accountLinks: { create: vi.fn(async () => ({ url: 'https://connect.stripe.test/onboard' })) },
    };
    const merchants = { setStripeAccount: vi.fn(async () => {}), updateStripeStatus: vi.fn(async () => {}) };
    const service = new StripeConnectService({ stripe, merchants, dashboardBaseUrl: 'https://app.test/', logger: silentLogger });
    return { service, stripe, merchants };
  }

  it('crée le compte Express du pays du commerçant puis renvoie le lien d’inscription', async () => {
    const ctx = setup();
    const url = await ctx.service.createOnboardingLink(merchant({ stripe_account_id: null }));
    expect(url).toBe('https://connect.stripe.test/onboard');
    expect(ctx.stripe.accounts.create).toHaveBeenCalledWith(
      {
        type: 'express',
        country: 'CH',
        email: 'contact@cavedulac.test',
        business_profile: { name: 'Cave du Lac' },
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { merchant_id: 'm1' },
      },
      { idempotencyKey: 'connect_account_m1' },
    );
    expect(ctx.merchants.setStripeAccount).toHaveBeenCalledWith('m1', 'acct_new');
    expect(ctx.stripe.accountLinks.create).toHaveBeenCalledWith({
      account: 'acct_new',
      type: 'account_onboarding',
      refresh_url: 'https://app.test/settings/payments?stripe=refresh',
      return_url: 'https://app.test/settings/payments?stripe=return',
    });
  });

  it('réutilise le compte existant', async () => {
    const ctx = setup();
    await ctx.service.createOnboardingLink(merchant());
    expect(ctx.stripe.accounts.create).not.toHaveBeenCalled();
    expect(ctx.stripe.accountLinks.create).toHaveBeenCalledWith(expect.objectContaining({ account: 'acct_1' }));
  });

  it('synchronise l’état du compte', async () => {
    const ctx = setup();
    expect(await ctx.service.syncAccountStatus(merchant())).toEqual({ connected: true, chargesEnabled: true, payoutsEnabled: true });
    expect(await ctx.service.syncAccountStatus({ stripe_account_id: null })).toEqual({
      connected: false, chargesEnabled: false, payoutsEnabled: false,
    });
  });
});
