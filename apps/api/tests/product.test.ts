import { randomBytes } from 'node:crypto';
import request from 'supertest';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SecretBox } from '../src/lib/crypto.js';
import { KeyedQueue } from '../src/lib/keyedQueue.js';
import { isShopOpen } from '../src/lib/openingHours.js';
import type { MerchantBilling } from '../src/repositories/merchants.repository.js';
import { buildSystemPrompt } from '../src/services/ai/prompts.js';
import { BillingService } from '../src/services/billing/billing.service.js';
import { priceLookupKeys } from '../src/services/billing/plans.js';
import { CustomerMessenger } from '../src/services/messaging/customerMessenger.js';
import { InstagramGateway } from '../src/services/messaging/gateways.js';
import { InboundMessageService } from '../src/services/messaging/inboundMessage.service.js';
import { fromInstagram } from '../src/services/messaging/inboundEvent.js';
import { InboxService } from '../src/services/messaging/inbox.service.js';
import { InstagramClient, splitMessage } from '../src/services/messaging/instagramClient.js';
import { signMetaPayload } from '../src/services/messaging/metaSignature.js';
import { MerchantSetupService, slugify } from '../src/services/onboarding/merchantSetup.service.js';
import { CheckoutService } from '../src/services/orders/checkout.service.js';
import { PaymentReminderService } from '../src/services/orders/paymentReminder.service.js';
import type { CustomerRow, MerchantIntegrationRow, MerchantRow, OrderRow } from '../src/types/database.js';
import { createInstagramWebhookHandler } from '../src/webhooks/instagram.webhook.js';
import { createPlatformEventHandlers } from '../src/webhooks/stripe.webhook.js';
import { conversation, customer, FakeMessages, FakeOrders, merchant, PRODUCT_CHEESE, products } from './fakes.js';
import { jsonResponse, silentLogger } from './helpers.js';

const secretBox = new SecretBox(randomBytes(32).toString('base64'));

describe('Horaires d’ouverture', () => {
  const shop = { timezone: 'Europe/Zurich', opening_hours: { wed: [['09:00', '12:00'], ['14:00', '19:00']] as Array<[string, string]> } };

  it('se lit dans le fuseau de la boutique', () => {
    // Mercredi 2 décembre 2026 : Zurich = UTC+1
    expect(isShopOpen(shop, new Date('2026-12-02T08:30:00Z'))).toBe(true); // 09:30
    expect(isShopOpen(shop, new Date('2026-12-02T11:30:00Z'))).toBe(false); // 12:30, pause de midi
    expect(isShopOpen(shop, new Date('2026-12-02T17:59:00Z'))).toBe(true); // 18:59
    expect(isShopOpen(shop, new Date('2026-12-02T18:00:00Z'))).toBe(false); // 19:00, fermeture
    expect(isShopOpen(shop, new Date('2026-12-03T09:00:00Z'))).toBe(false); // jeudi : fermé
  });

  it('considère ouverte une boutique sans horaires renseignés', () => {
    expect(isShopOpen({ timezone: 'Europe/Paris', opening_hours: {} }, new Date())).toBe(true);
  });

  it('bloque la création du lien de paiement quand la boutique est fermée', async () => {
    const orders = new FakeOrders();
    const quotes = { reusableQuote: vi.fn(), quoteForConversation: vi.fn() };
    const service = new CheckoutService({
      products: { findByIds: async () => products() },
      orders,
      customers: { saveDeliveryDetails: async () => {} },
      conversations: { update: async () => {} },
      quotes,
      provider: { createCheckoutSession: vi.fn() },
      logger: silentLogger,
      now: () => new Date('2026-12-02T21:00:00Z'), // 22:00 à Zurich
    });
    const result = await service.createFromConversation(
      { merchant: merchant({ opening_hours: shop.opening_hours }), customer: customer(), conversation: conversation() },
      { items: [{ productId: PRODUCT_CHEESE, quantity: 1 }], dropoffAddress: 'Rue X 1, Genève', recipientName: 'Léa', recipientPhone: null, dropoffNotes: null, ageConfirmed: false },
    );
    expect(result).toEqual({ status: 'shop_closed' });
    expect(orders.rows).toHaveLength(0);
    expect(quotes.quoteForConversation).not.toHaveBeenCalled();
  });
});

describe('Vente additionnelle', () => {
  const prompt = (plan: MerchantRow['plan']) =>
    buildSystemPrompt({ merchant: merchant({ plan }), customer: customer(), channel: 'whatsapp', now: new Date() });

  it('n’est proposée que sur les offres Pro et Multi', () => {
    expect(prompt('pro')).toContain('# Vente additionnelle');
    expect(prompt('multi')).toContain('# Vente additionnelle');
    expect(prompt('starter')).not.toContain('Vente additionnelle');
  });
});

function setupService(overrides: { existing?: MerchantRow | null; integration?: Partial<MerchantIntegrationRow> } = {}) {
  const state = { integration: { ...(overrides.integration ?? {}) } as Partial<MerchantIntegrationRow>, created: [] as object[] };
  const merchants = {
    findByOwnerUserId: async () => overrides.existing ?? null,
    create: vi.fn(async (row: object) => {
      state.created.push(row);
      return merchant(row as Partial<MerchantRow>);
    }),
    setWhatsAppNumber: vi.fn(async (): Promise<'ok' | 'already_used'> => 'ok'),
    setInstagramAccount: vi.fn(async (): Promise<'ok' | 'already_used'> => 'ok'),
  };
  const whatsapp = { getPhoneNumber: vi.fn(async () => ({ displayPhoneNumber: '+41 22 000 00 00', verifiedName: 'Cave du Lac' })) };
  const instagram = { getAccount: vi.fn(async () => ({ accountId: '1789', username: 'cavedulac' })) };
  const uberTokens = { getAccessToken: vi.fn(async () => 'token'), invalidate: vi.fn() };
  const service = new MerchantSetupService({
    merchants,
    integrations: {
      findByMerchantId: async () => state.integration as MerchantIntegrationRow,
      upsert: async (_id, fields) => void Object.assign(state.integration, fields),
    },
    products: { count: async () => 0 },
    whatsapp,
    instagram,
    uberTokens,
    secretBox,
    apiBaseUrl: 'https://api.test/',
    hasPlatformUberAccount: false,
    logger: silentLogger,
  });
  return { service, state, merchants, whatsapp, instagram, uberTokens };
}

describe('Inscription et connexions', () => {
  const user = { id: 'user-1', email: 'contact@fleurs.test' };
  const shop = { name: 'Fleurs & Thé d’Élise', vertical: 'fleuriste', country: 'BE' as const, pickupAddress: 'Rue Neuve 12, 1000 Bruxelles', pickupPhone: '0032 2 123 45 67' };

  it('crée la boutique avec la devise et le fuseau du pays', async () => {
    const { service, state } = setupService();
    await service.createShop(user, shop);
    expect(state.created[0]).toMatchObject({
      owner_user_id: 'user-1',
      name: 'Fleurs & Thé d’Élise',
      vertical: 'fleuriste',
      contact_email: 'contact@fleurs.test',
      country: 'BE',
      currency: 'EUR',
      timezone: 'Europe/Brussels',
      pickup_phone: '+3221234567',
    });
    expect((state.created[0] as { slug: string }).slug).toMatch(/^fleurs-the-d-elise-[0-9a-f]{6}$/);
  });

  it('attribue le franc suisse aux boutiques suisses', async () => {
    const { service, state } = setupService();
    await service.createShop(user, { ...shop, country: 'CH', pickupPhone: '+41221234567' });
    expect(state.created[0]).toMatchObject({ currency: 'CHF', timezone: 'Europe/Zurich' });
  });

  it('refuse une seconde boutique ou un téléphone inexploitable', async () => {
    await expect(setupService({ existing: merchant() }).service.createShop(user, shop)).rejects.toMatchObject({ statusCode: 409, code: 'shop_exists' });
    await expect(setupService().service.createShop(user, { ...shop, pickupPhone: '12' })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_phone' });
  });

  it('génère un identifiant d’URL valide même pour un nom sans lettres', () => {
    expect(slugify('★★★')).toMatch(/^boutique-[0-9a-f]{6}$/);
    expect(slugify('Épicerie   Fine — Ô Délices')).toMatch(/^epicerie-fine-o-delices-[0-9a-f]{6}$/);
  });

  it('vérifie les identifiants WhatsApp auprès de Meta avant de les chiffrer', async () => {
    const { service, state, merchants, whatsapp } = setupService();
    const result = await service.connectWhatsApp(merchant(), { phoneNumberId: '1234567890', accessToken: 'EAAG-secret-token-123456' });
    expect(result).toEqual({ displayNumber: '+41 22 000 00 00' });
    expect(whatsapp.getPhoneNumber).toHaveBeenCalledWith({ phoneNumberId: '1234567890', accessToken: 'EAAG-secret-token-123456' });
    expect(merchants.setWhatsAppNumber).toHaveBeenCalledWith('m1', { phoneNumberId: '1234567890', displayNumber: '+41 22 000 00 00' });
    expect(state.integration.whatsapp_access_token_enc).not.toContain('EAAG');
    expect(secretBox.decrypt(state.integration.whatsapp_access_token_enc!)).toBe('EAAG-secret-token-123456');
  });

  it('n’enregistre rien si Meta refuse les identifiants ou si le numéro est déjà pris', async () => {
    const rejected = setupService();
    rejected.whatsapp.getPhoneNumber.mockRejectedValueOnce(new Error('190'));
    await expect(rejected.service.connectWhatsApp(merchant(), { phoneNumberId: '1', accessToken: 'x' })).rejects.toMatchObject({ statusCode: 422, code: 'whatsapp_rejected' });
    expect(rejected.merchants.setWhatsAppNumber).not.toHaveBeenCalled();
    expect(rejected.state.integration).toEqual({});

    const taken = setupService();
    taken.merchants.setWhatsAppNumber.mockResolvedValueOnce('already_used');
    await expect(taken.service.connectWhatsApp(merchant(), { phoneNumberId: '1', accessToken: 'x' })).rejects.toMatchObject({ statusCode: 409 });
    expect(taken.state.integration).toEqual({});
  });

  it('vérifie le compte Uber Direct en demandant un jeton, puis chiffre le secret', async () => {
    const { service, state, uberTokens } = setupService();
    const input = { customerId: 'cus-uuid-1', clientId: 'client-id-1', clientSecret: 'uber-secret-1', webhookSigningKey: 'signing-key-1' };
    await service.connectUber(merchant(), input);
    expect(uberTokens.invalidate).toHaveBeenCalledWith('client-id-1');
    expect(uberTokens.getAccessToken).toHaveBeenCalledWith(input);
    expect(state.integration).toMatchObject({ uber_customer_id: 'cus-uuid-1', uber_client_id: 'client-id-1' });
    expect(secretBox.decrypt(state.integration.uber_client_secret_enc!)).toBe('uber-secret-1');
    expect(secretBox.decrypt(state.integration.uber_webhook_signing_key_enc!)).toBe('signing-key-1');

    const rejected = setupService();
    rejected.uberTokens.getAccessToken.mockRejectedValueOnce(new Error('invalid_client'));
    await expect(rejected.service.connectUber(merchant(), input)).rejects.toMatchObject({ statusCode: 422, code: 'uber_rejected' });
    expect(rejected.state.integration).toEqual({});
  });

  it('relie le compte Instagram que le jeton désigne', async () => {
    const { service, state, merchants } = setupService();
    expect(await service.connectInstagram(merchant(), { accessToken: 'IGAA-token-1234567890' })).toEqual({ username: 'cavedulac' });
    expect(merchants.setInstagramAccount).toHaveBeenCalledWith('m1', '1789');
    expect(secretBox.decrypt(state.integration.instagram_access_token_enc!)).toBe('IGAA-token-1234567890');
  });

  it('résume les connexions sans jamais exposer un secret', async () => {
    const { service } = setupService({
      integration: { whatsapp_access_token_enc: secretBox.encrypt('wa-secret'), uber_customer_id: 'cus-1', uber_client_id: 'cli-1', uber_client_secret_enc: secretBox.encrypt('uber-secret') },
    });
    const summary = await service.integrations(merchant());
    expect(summary).toEqual({
      whatsapp: { connected: true, displayNumber: '+41 22 000 00 00', phoneNumberId: 'pn_1' },
      instagram: { connected: false, accountId: null },
      uber: { connected: true, customerId: 'cus-1', usesPlatformAccount: false },
      webhooks: { whatsapp: 'https://api.test/webhooks/whatsapp', instagram: 'https://api.test/webhooks/instagram', uber: 'https://api.test/webhooks/uber' },
    });
    expect(JSON.stringify(summary)).not.toMatch(/secret|_enc/);
  });

  it('liste ce qu’il reste à configurer', async () => {
    const { service } = setupService();
    expect(await service.status(merchant({ whatsapp_phone_number_id: null, stripe_charges_enabled: false }))).toEqual({
      shop: true, catalog: false, whatsapp: false, delivery: false, payments: false,
    });
  });
});

describe('Boîte de réception', () => {
  const NOW = new Date('2026-12-02T17:00:00Z');
  function setup(conv = conversation({ last_inbound_at: '2026-12-02T16:00:00Z' }), recipient: CustomerRow = customer()) {
    const messages = new FakeMessages();
    const sendToCustomer = vi.fn(async () => true);
    const update = vi.fn(async () => {});
    const service = new InboxService({
      conversations: { findById: async (id) => (id === conv.id ? conv : null), update },
      customers: { findById: async () => recipient },
      messages,
      messenger: { sendToCustomer },
      logger: silentLogger,
      now: () => NOW,
    });
    return { service, messages, sendToCustomer, update };
  }

  it('envoie la réponse du commerçant, la garde dans le fil et met l’IA en pause sur ce fil', async () => {
    const ctx = setup();
    await ctx.service.reply(merchant(), 'conv1', 'Bonjour, je vous le mets de côté.');
    expect(ctx.sendToCustomer).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), expect.objectContaining({ id: 'c1' }), 'Bonjour, je vous le mets de côté.');
    expect(ctx.messages.rows[0]).toMatchObject({ role: 'merchant', content: 'Bonjour, je vous le mets de côté.' });
    expect(ctx.update).toHaveBeenCalledWith('conv1', { ai_paused: true, last_message_at: NOW.toISOString() });
  });

  it('refuse de répondre hors de la fenêtre de 24 heures', async () => {
    for (const last of ['2026-12-01T16:59:00Z', null]) {
      const ctx = setup(conversation({ last_inbound_at: last }));
      await expect(ctx.service.reply(merchant(), 'conv1', 'Bonjour')).rejects.toMatchObject({ statusCode: 409, code: 'outside_reply_window' });
      expect(ctx.sendToCustomer).not.toHaveBeenCalled();
    }
  });

  it('ne donne pas accès au fil d’une autre boutique', async () => {
    const ctx = setup(conversation({ merchant_id: 'autre', last_inbound_at: '2026-12-02T16:00:00Z' }));
    await expect(ctx.service.reply(merchant(), 'conv1', 'Bonjour')).rejects.toMatchObject({ statusCode: 404 });
    await expect(ctx.service.reply(merchant(), 'inconnu', 'Bonjour')).rejects.toMatchObject({ statusCode: 404 });
    expect(ctx.sendToCustomer).not.toHaveBeenCalled();
  });
});

describe('Relance des paniers abandonnés', () => {
  async function setup(orderOverrides: Partial<OrderRow> = {}) {
    const orders = new FakeOrders();
    const order = await orders.create({
      merchant_id: 'm1', customer_id: 'c1', conversation_id: 'conv1', channel: 'whatsapp', items: [], currency: 'CHF',
      subtotal_cents: 0, delivery_fee_cents: 0, total_cents: 0, application_fee_cents: 0, dropoff_name: null,
      dropoff_phone: null, dropoff_address: 'x', dropoff_notes: null, requires_age_check: false,
      uber_quote_id: null, uber_quote_expires_at: null, estimated_dropoff_at: null,
    });
    Object.assign(order, { checkout_url: 'https://pay.test/1', checkout_expires_at: '2026-12-02T17:30:00Z', ...orderOverrides });
    const sendAboutOrder = vi.fn(async (_o: OrderRow, _m: MerchantRow, _t: string) => true);
    const claim = vi.fn(async () => [order.id, 'commande-disparue']);
    const service = new PaymentReminderService({
      orders: { claimPaymentReminders: claim, findById: (id) => orders.findById(id) },
      merchants: { findById: async () => merchant() },
      messenger: { sendAboutOrder },
      logger: silentLogger,
      delayMinutes: 15,
    });
    return { service, sendAboutOrder, claim };
  }

  it('renvoie le lien de paiement avec son heure limite', async () => {
    const ctx = await setup();
    expect(await ctx.service.run()).toBe(1);
    expect(ctx.claim).toHaveBeenCalledWith(15);
    const text = ctx.sendAboutOrder.mock.calls[0]![2];
    expect(text).toContain('https://pay.test/1');
    expect(text).toContain("jusqu'à 18:30");
    expect(text).toContain('Cave du Lac');
  });

  it('ne relance pas une commande payée entre-temps', async () => {
    const ctx = await setup({ status: 'paid' });
    expect(await ctx.service.run()).toBe(0);
    expect(ctx.sendAboutOrder).not.toHaveBeenCalled();
  });

  it('continue après un envoi raté', async () => {
    const ctx = await setup();
    ctx.sendAboutOrder.mockRejectedValueOnce(new Error('WhatsApp KO'));
    await expect(ctx.service.run()).resolves.toBe(0);
  });
});

describe('Remboursements et abonnements (webhooks Stripe)', () => {
  const fulfillment = { handleCheckoutPaid: vi.fn(async () => {}), handleCheckoutExpired: vi.fn(async () => {}) };
  const event = (type: string, object: object) => ({ id: 'evt', type, data: { object } }) as unknown as Stripe.Event;

  it('passe la commande à « remboursée » sur un remboursement intégral seulement', async () => {
    const orders = { markRefundedByPaymentIntent: vi.fn(async () => true) };
    const handlers = createPlatformEventHandlers(fulfillment, orders);
    await handlers['charge.refunded']!(event('charge.refunded', { id: 'ch_1', refunded: false, payment_intent: 'pi_1' }));
    expect(orders.markRefundedByPaymentIntent).not.toHaveBeenCalled();
    await handlers['charge.refunded']!(event('charge.refunded', { id: 'ch_1', refunded: true, payment_intent: 'pi_1' }));
    expect(orders.markRefundedByPaymentIntent).toHaveBeenCalledWith('pi_1');
  });

  it('ne traite pas une souscription d’abonnement comme une commande client', async () => {
    const handlers = createPlatformEventHandlers(fulfillment);
    await handlers['checkout.session.completed']!(event('checkout.session.completed', { id: 'cs_sub', mode: 'subscription', payment_status: 'paid' }));
    expect(fulfillment.handleCheckoutPaid).not.toHaveBeenCalled();
  });

  it('transmet les changements d’abonnement à la facturation', async () => {
    const billing = { syncSubscription: vi.fn(async () => {}) };
    const handlers = createPlatformEventHandlers(fulfillment, undefined, billing);
    await handlers['customer.subscription.updated']!(event('customer.subscription.updated', { id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { merchant_id: 'm1', plan: 'pro' } }));
    expect(billing.syncSubscription).toHaveBeenCalledWith({ id: 'sub_1', status: 'active', customerId: 'cus_1', metadata: { merchant_id: 'm1', plan: 'pro' } });
  });
});

describe('Abonnement SaaS', () => {
  function setup(m: MerchantRow = merchant({ currency: 'EUR', country: 'FR' })) {
    const updates: Array<Partial<MerchantBilling>> = [];
    const stripe = {
      customers: { create: vi.fn(async () => ({ id: 'cus_new' })) },
      prices: {
        list: vi.fn(async (params: Stripe.PriceListParams) => ({
          data: (params.lookup_keys ?? []).map((key) => ({ id: `price_${key}`, lookup_key: key })),
        })),
      },
      checkout: { sessions: { create: vi.fn(async (_params: Stripe.Checkout.SessionCreateParams) => ({ url: 'https://billing.stripe.test/c' })) } },
      billingPortal: { sessions: { create: vi.fn(async () => ({ url: 'https://billing.stripe.test/p' })) } },
      billing: { meterEvents: { create: vi.fn(async () => ({})) } },
    };
    const service = new BillingService({
      stripe,
      merchants: {
        findById: async (id) => (id === m.id ? m : null),
        findByStripeCustomerId: async (id) => (id === m.stripe_customer_id ? m : null),
        updateBilling: async (_id, billing) => void updates.push(billing),
      },
      dashboardBaseUrl: 'https://app.test',
      logger: silentLogger,
    });
    return { service, stripe, updates, m };
  }

  it('ouvre la souscription avec abonnement, commandes à l’usage et frais d’installation', async () => {
    const { service, stripe, updates } = setup();
    expect(await service.createSubscriptionCheckout(merchant({ currency: 'EUR' }), 'pro')).toBe('https://billing.stripe.test/c');
    expect(updates).toEqual([{ stripe_customer_id: 'cus_new' }]);
    const params = stripe.checkout.sessions.create.mock.calls[0]![0];
    expect(params).toMatchObject({
      mode: 'subscription',
      customer: 'cus_new',
      line_items: [
        { price: 'price_ctd_pro_base_eur', quantity: 1 },
        { price: 'price_ctd_pro_orders_eur' },
        { price: 'price_ctd_setup_eur', quantity: 1 },
      ],
      allow_promotion_codes: true,
      subscription_data: { metadata: { merchant_id: 'm1', plan: 'pro' } },
      success_url: 'https://app.test/settings/billing?subscription=success',
    });
  });

  it('utilise les tarifs en francs pour une boutique suisse', () => {
    expect(priceLookupKeys('starter', 'CHF')).toEqual({ base: 'ctd_starter_base_chf', orders: 'ctd_starter_orders_chf', setup: 'ctd_setup_chf' });
  });

  it('refuse proprement une offre dont les tarifs ne sont pas créés dans Stripe', async () => {
    const { service, stripe } = setup();
    stripe.prices.list.mockResolvedValueOnce({ data: [] });
    await expect(service.createSubscriptionCheckout(merchant({ stripe_customer_id: 'cus_1' }), 'pro')).rejects.toMatchObject({ statusCode: 503, code: 'plan_not_configured' });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('recopie sur la boutique les conditions de l’offre souscrite', async () => {
    const eur = setup();
    await eur.service.syncSubscription({ id: 'sub_1', status: 'active', customerId: 'cus_1', metadata: { merchant_id: 'm1', plan: 'pro' } });
    expect(eur.updates[0]).toEqual({
      subscription_status: 'active', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1',
      plan: 'pro', included_orders: 300, overage_fee_cents: 90, transaction_fee_bps: 100,
    });

    const chf = setup(merchant({ currency: 'CHF' }));
    await chf.service.syncSubscription({ id: 'sub_2', status: 'active', customerId: 'cus_1', metadata: { merchant_id: 'm1', plan: 'starter' } });
    expect(chf.updates[0]).toMatchObject({ plan: 'starter', included_orders: 100, overage_fee_cents: 150, transaction_fee_bps: 150 });
  });

  it('suit les impayés et les résiliations, sans écraser un abonnement plus récent', async () => {
    const pastDue = setup();
    await pastDue.service.syncSubscription({ id: 'sub_1', status: 'unpaid', customerId: 'cus_1', metadata: { merchant_id: 'm1' } });
    expect(pastDue.updates[0]).toMatchObject({ subscription_status: 'past_due' });
    expect(pastDue.updates[0]).not.toHaveProperty('plan');

    const canceled = setup(merchant({ stripe_subscription_id: 'sub_1' }));
    await canceled.service.syncSubscription({ id: 'sub_1', status: 'canceled', customerId: 'cus_1', metadata: { merchant_id: 'm1' } });
    expect(canceled.updates[0]).toMatchObject({ subscription_status: 'canceled' });

    const replaced = setup(merchant({ stripe_subscription_id: 'sub_nouveau' }));
    await replaced.service.syncSubscription({ id: 'sub_ancien', status: 'canceled', customerId: 'cus_1', metadata: { merchant_id: 'm1' } });
    expect(replaced.updates).toEqual([]);

    const incomplete = setup();
    await incomplete.service.syncSubscription({ id: 'sub_1', status: 'incomplete', customerId: 'cus_1', metadata: { merchant_id: 'm1' } });
    expect(incomplete.updates).toEqual([]);
  });

  it('déclare chaque commande payée une seule fois, sans jamais bloquer la livraison', async () => {
    const { service, stripe } = setup();
    await service.reportPaidOrder({ id: 'm1', stripe_customer_id: null }, 'order-1');
    expect(stripe.billing.meterEvents.create).not.toHaveBeenCalled();

    await service.reportPaidOrder({ id: 'm1', stripe_customer_id: 'cus_1' }, 'order-1');
    expect(stripe.billing.meterEvents.create).toHaveBeenCalledWith({
      event_name: 'ctd_paid_order',
      identifier: 'order_order-1',
      payload: { stripe_customer_id: 'cus_1', value: '1' },
    });

    stripe.billing.meterEvents.create.mockRejectedValueOnce(new Error('Stripe KO'));
    await expect(service.reportPaidOrder({ id: 'm1', stripe_customer_id: 'cus_1' }, 'order-2')).resolves.toBeUndefined();
  });

  it('ouvre l’espace de gestion, sauf sans abonnement', async () => {
    const { service } = setup();
    expect(await service.createPortalLink(merchant({ stripe_customer_id: 'cus_1' }))).toBe('https://billing.stripe.test/p');
    await expect(service.createPortalLink(merchant())).rejects.toMatchObject({ statusCode: 409, code: 'no_subscription' });
  });
});

describe('Instagram', () => {
  const ACCOUNT_ID = '1789';

  it('ramène les messages privés à la forme commune', () => {
    const base = { sender: { id: 'client-9' }, recipient: { id: ACCOUNT_ID } };
    expect(fromInstagram(ACCOUNT_ID, { ...base, message: { mid: 'm1', text: 'Bonjour' } })).toEqual({
      channel: 'instagram', accountId: ACCOUNT_ID, from: 'client-9', contactName: null, messageId: 'm1',
      content: { type: 'text', text: 'Bonjour' },
    });
    expect(fromInstagram(ACCOUNT_ID, { ...base, message: { mid: 'm2', attachments: [{ type: 'audio', payload: { url: 'https://cdn.test/a.mp4' } }] } })!.content)
      .toEqual({ type: 'audio', media: { url: 'https://cdn.test/a.mp4' } });
    expect(fromInstagram(ACCOUNT_ID, { ...base, message: { mid: 'm3', text: 'Ma liste', attachments: [{ type: 'image', payload: { url: 'https://cdn.test/i.jpg' } }] } })!.content)
      .toEqual({ type: 'image', media: { url: 'https://cdn.test/i.jpg' }, caption: 'Ma liste' });
    expect(fromInstagram(ACCOUNT_ID, { ...base, message: { mid: 'm4', attachments: [{ type: 'share' }] } })!.content).toEqual({ type: 'unsupported', kind: 'share' });
  });

  it('ignore l’écho de nos propres envois', () => {
    expect(fromInstagram(ACCOUNT_ID, { sender: { id: ACCOUNT_ID }, message: { mid: 'm1', text: 'x', is_echo: true } })).toBeNull();
    expect(fromInstagram(ACCOUNT_ID, { sender: { id: ACCOUNT_ID }, message: { mid: 'm1', text: 'x' } })).toBeNull();
    expect(fromInstagram(ACCOUNT_ID, { sender: { id: 'c' } })).toBeNull();
  });

  it('découpe les longs messages sans couper un mot', () => {
    const text = Array.from({ length: 300 }, (_, i) => `mot${i}`).join(' ');
    const parts = splitMessage(text, 200);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 200)).toBe(true);
    expect(parts.join(' ')).toBe(text);
    expect(splitMessage('court')).toEqual(['court']);
  });

  it('envoie, vérifie un jeton et refuse une pièce jointe non HTTPS', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('/me?') ? jsonResponse({ user_id: '1789', username: 'cavedulac' }) : jsonResponse({ message_id: 'x' }),
    );
    const client = new InstagramClient({ graphApiVersion: 'v21.0', logger: silentLogger, fetchFn: fetchFn as unknown as typeof fetch });
    expect(await client.getAccount('token')).toEqual({ accountId: '1789', username: 'cavedulac' });
    await client.sendText({ accountId: '1789', accessToken: 'token' }, 'client-9', 'Bonjour');
    const [url, init] = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.instagram.com/v21.0/1789/messages');
    expect(JSON.parse(init.body as string)).toEqual({ recipient: { id: 'client-9' }, message: { text: 'Bonjour' } });
    await expect(client.downloadAttachment('http://interne.test/x')).rejects.toThrow(/URL refusée/);
  });

  it('prend une commande de bout en bout sur Instagram', async () => {
    const m = merchant({ instagram_account_id: ACCOUNT_ID });
    const igCustomer = customer({ id: 'c-ig', channel: 'instagram', channel_user_id: 'client-9', phone: null });
    const client = {
      sendText: vi.fn(async () => {}),
      markSeenAndTyping: vi.fn(async () => {}),
      downloadAttachment: vi.fn(async () => ({ data: Buffer.from('audio'), mimeType: 'audio/mp4' })),
    };
    const gateway = new InstagramGateway(
      { findByInstagramAccountId: async (id) => (id === ACCOUNT_ID ? m : null) },
      { findByMerchantId: async () => ({ instagram_access_token_enc: secretBox.encrypt('ig-token') }) as MerchantIntegrationRow },
      secretBox,
      client,
    );
    const messages = new FakeMessages();
    const upsert = vi.fn(async () => igCustomer);
    const service = new InboundMessageService({
      gateways: { instagram: gateway },
      customers: { upsertFromChannel: upsert },
      conversations: { getOrCreate: async () => conversation({ channel: 'instagram', customer_id: 'c-ig' }), update: async () => {} },
      messages,
      transcriber: { transcribe: async () => 'un bouquet de pivoines' },
      imageReader: { describe: async () => '' },
      agent: { reply: async () => 'Avec plaisir !' },
      queue: new KeyedQueue(),
      logger: silentLogger,
    });

    const dispatched: Promise<void>[] = [];
    const noop = ((_req: unknown, res: { sendStatus: (c: number) => void }) => res.sendStatus(204)) as never;
    const app = createApp({
      logger: silentLogger,
      webhooks: {
        uber: noop, whatsapp: noop, whatsappVerify: noop, stripe: noop, stripeConnect: noop,
        instagram: createInstagramWebhookHandler({
          appSecret: 'ig-secret',
          dispatch: (event) => {
            const done = service.enqueue(event);
            dispatched.push(done);
            return done;
          },
          logger: silentLogger,
        }),
      },
    });
    const body = JSON.stringify({
      object: 'instagram',
      entry: [{ id: ACCOUNT_ID, messaging: [
        { sender: { id: 'client-9' }, recipient: { id: ACCOUNT_ID }, message: { mid: 'mid.1', attachments: [{ type: 'audio', payload: { url: 'https://cdn.test/a.mp4' } }] } },
        { sender: { id: ACCOUNT_ID }, recipient: { id: 'client-9' }, message: { mid: 'mid.2', text: 'écho', is_echo: true } },
      ] }],
    });

    const unsigned = await request(app).post('/webhooks/instagram').set('Content-Type', 'application/json').set('X-Hub-Signature-256', 'sha256=00').send(body);
    expect(unsigned.status).toBe(401);

    const res = await request(app).post('/webhooks/instagram').set('Content-Type', 'application/json').set('X-Hub-Signature-256', signMetaPayload(body, 'ig-secret')).send(body);
    expect(res.status).toBe(200);
    await Promise.all(dispatched);

    expect(dispatched).toHaveLength(1); // l'écho n'est pas traité
    expect(upsert).toHaveBeenCalledWith({ merchantId: 'm1', channel: 'instagram', channelUserId: 'client-9', displayName: null, phone: null });
    expect(client.downloadAttachment).toHaveBeenCalledWith('https://cdn.test/a.mp4');
    expect(messages.rows[0]).toMatchObject({ role: 'customer', content_type: 'audio', content: '[Note vocale] un bouquet de pivoines', external_message_id: 'mid.1' });
    expect(client.sendText).toHaveBeenCalledWith({ accountId: ACCOUNT_ID, accessToken: 'ig-token' }, 'client-9', 'Avec plaisir !');

    // Les messages à l'initiative de la boutique (suivi de livraison) partent aussi sur Instagram.
    const messenger = new CustomerMessenger({ customers: { findById: async () => igCustomer }, messages, gateways: { instagram: gateway }, logger: silentLogger });
    expect(await messenger.sendToCustomer(m, igCustomer, 'Votre commande est en chemin')).toBe(true);
    expect(await messenger.sendToCustomer(m, customer(), 'WhatsApp non configuré ici')).toBe(false);
  });
});
