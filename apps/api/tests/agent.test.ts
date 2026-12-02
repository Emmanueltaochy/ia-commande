import { describe, expect, it, vi } from 'vitest';
import { UberDirectError } from '../src/lib/errors.js';
import { AgentService } from '../src/services/ai/agent.service.js';
import { ConversationMemory } from '../src/services/ai/conversationMemory.js';
import { createCreatePaymentLinkTool } from '../src/services/ai/tools/createPaymentLink.tool.js';
import { createGetDeliveryQuoteTool } from '../src/services/ai/tools/getDeliveryQuote.tool.js';
import { createSearchCatalogTool } from '../src/services/ai/tools/searchCatalog.tool.js';
import {
  CheckoutService,
  CheckoutUnavailableError,
  type CheckoutProvider,
} from '../src/services/orders/checkout.service.js';
import { DeliveryQuoteService } from '../src/services/orders/deliveryQuote.service.js';
import type { DeliveryQuote } from '../src/types/uber.js';
import {
  conversation,
  customer,
  FakeMessages,
  FakeOrders,
  merchant,
  PRODUCT_CHEESE,
  PRODUCT_WINE,
  products,
  ScriptedChatModel,
  type ScriptedTurn,
} from './fakes.js';
import { silentLogger } from './helpers.js';

const NOW = new Date('2026-12-02T17:00:00Z');
const ADDRESS = 'Rue de Carouge 10, 1205 Genève';

function uberQuote(overrides: Partial<DeliveryQuote> = {}): DeliveryQuote {
  return {
    quoteId: 'dqt_1',
    feeCents: 900,
    currency: 'CHF',
    expiresAt: '2026-12-02T17:15:00Z',
    dropoffEta: '2026-12-02T17:38:00Z',
    durationMinutes: 38,
    pickupDurationMinutes: 12,
    ...overrides,
  };
}

function setup(script: ScriptedTurn[], options: { provider?: CheckoutProvider } = {}) {
  const context = { merchant: merchant(), customer: customer(), conversation: conversation() };
  const catalog = products();
  const messages = new FakeMessages();
  const orders = new FakeOrders();
  let now = NOW;

  const uber = { createDeliveryQuote: vi.fn(async () => uberQuote()) };
  const conversations = { update: vi.fn(async () => {}) };
  const customers = { saveDeliveryDetails: vi.fn(async () => {}) };
  const provider: CheckoutProvider = options.provider ?? {
    createCheckoutSession: vi.fn(async ({ order }) => ({
      sessionId: 'cs_1',
      url: `https://pay.test/${order.id}`,
      expiresAt: '2026-12-02T17:30:00Z',
    })),
  };

  const quotes = new DeliveryQuoteService({ uber, conversations, now: () => now });
  const checkout = new CheckoutService({
    products: {
      findByIds: async (_merchantId, ids) => catalog.filter((product) => ids.includes(product.id)),
    },
    orders,
    customers,
    conversations,
    quotes,
    provider,
    logger: silentLogger,
  });
  const search = vi.fn(async (_merchantId: string, query: string) =>
    catalog
      .filter((product) => product.name.toLowerCase().includes(query.toLowerCase()))
      .map((product) => ({ ...product, score: 1 })),
  );

  const model = new ScriptedChatModel(script);
  const agent = new AgentService({
    model,
    tools: [
      createSearchCatalogTool({ search }),
      createGetDeliveryQuoteTool(quotes, silentLogger),
      createCreatePaymentLinkTool(checkout, silentLogger),
    ],
    memory: new ConversationMemory(messages, 30),
    messages,
    logger: silentLogger,
    maxToolIterations: 4,
    now: () => now,
  });

  const say = async (text: string) => {
    await messages.insert({
      conversationId: context.conversation.id,
      merchantId: context.merchant.id,
      role: 'customer',
      content: text,
    });
    return agent.reply(context);
  };

  return {
    agent, say, model, messages, orders, uber, provider, customers, conversations, context, catalog,
    setNow: (date: Date) => (now = date),
  };
}

const paymentArgs = (overrides: object = {}) => ({
  items: [{ product_id: PRODUCT_WINE, quantity: 2 }],
  dropoff_address: ADDRESS,
  recipient_name: 'Léa Martin',
  recipient_phone: null,
  dropoff_notes: 'Code 1234',
  age_confirmed: true,
  ...overrides,
});

describe('Agent : commande complète', () => {
  it('enchaîne recherche, devis, puis lien de paiement sur trois messages', async () => {
    const ctx = setup([
      { call: [{ name: 'search_catalog', args: { query: 'chasselas', category: null } }] },
      { say: 'Nous avons le Chasselas de Lavaux 2023 à 24,00 CHF. Combien en voulez-vous ?' },
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Total 57,00 CHF livraison comprise. Je confirme ?' },
      { call: [{ name: 'create_payment_link', args: paymentArgs() }] },
      { say: 'Voici votre lien : https://pay.test/order_1' },
    ]);

    // 1. Recherche catalogue
    expect(await ctx.say('Bonjour, vous avez du chasselas ?')).toContain('Chasselas de Lavaux');
    expect(ctx.model.lastToolResults()[0]!.products[0]).toMatchObject({
      product_id: PRODUCT_WINE,
      in_stock: true,
      stock_quantity: 5,
      requires_age_check: true,
    });
    expect(ctx.model.lastToolResults()[0]!.products[0].price).toMatch(/24,00/);

    // 2. Devis de livraison : pickup du commerçant, colis prêt après le temps de préparation
    await ctx.say(`2 bouteilles, livrées ${ADDRESS}`);
    expect(ctx.uber.createDeliveryQuote).toHaveBeenCalledWith('m1', {
      pickup: { address: 'Rue du Rhône 1, 1204 Genève', latitude: 46.2, longitude: 6.14 },
      dropoff: { address: ADDRESS },
      pickupReadyAt: new Date('2026-12-02T17:10:00Z'),
    });
    const quoteResult = ctx.model.lastToolResults().at(-1)!;
    expect(quoteResult.delivery_fee).toMatch(/9,00/);
    expect(quoteResult.estimated_arrival).toBe('18:38'); // heure de Zurich
    expect(ctx.context.conversation.context.lastQuote?.quoteId).toBe('dqt_1');

    // 3. Confirmation -> commande + lien
    expect(await ctx.say('Oui, et je suis majeure')).toContain('https://pay.test/order_1');

    expect(ctx.orders.rows).toHaveLength(1);
    expect(ctx.orders.rows[0]).toMatchObject({
      merchant_id: 'm1',
      customer_id: 'c1',
      conversation_id: 'conv1',
      channel: 'whatsapp',
      currency: 'CHF',
      // Prix relus en base, jamais fournis par le modèle
      items: [
        {
          product_id: PRODUCT_WINE,
          name: 'Chasselas de Lavaux 2023',
          quantity: 2,
          unit_price_cents: 2400,
          total_cents: 4800,
        },
      ],
      subtotal_cents: 4800,
      delivery_fee_cents: 900,
      total_cents: 5700,
      application_fee_cents: 48, // 1,0 % du panier, hors livraison
      dropoff_name: 'Léa Martin',
      dropoff_phone: '+41790000000',
      dropoff_address: ADDRESS,
      dropoff_notes: 'Code 1234',
      requires_age_check: true,
      uber_quote_id: 'dqt_1',
      checkout_url: 'https://pay.test/order_1',
      stripe_checkout_session_id: 'cs_1',
    });
    // Le devis déjà présenté est réutilisé : un seul appel à Uber
    expect(ctx.uber.createDeliveryQuote).toHaveBeenCalledTimes(1);
    expect(ctx.context.conversation.status).toBe('awaiting_payment');
    expect(ctx.customers.saveDeliveryDetails).toHaveBeenCalledWith('c1', {
      address: ADDRESS,
      notes: 'Code 1234',
      phone: '+41790000000',
    });

    const linkResult = ctx.model.lastToolResults().at(-1)!;
    expect(linkResult).toMatchObject({ payment_url: 'https://pay.test/order_1', order_number: 1 });
    expect(linkResult.total).toMatch(/57,00/);
  });

  it('garde en mémoire les échanges précédents, appels d’outils compris', async () => {
    const ctx = setup([
      { call: [{ name: 'search_catalog', args: { query: 'gruyère', category: null } }] },
      { say: 'Oui, du Gruyère AOP 18 mois.' },
      { say: 'Avec plaisir !' },
    ]);
    await ctx.say('Du gruyère ?');
    await ctx.say('Merci');

    const roles = ctx.model.requests.at(-1)!.messages.map((message) => message.role);
    expect(roles).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
    expect(ctx.messages.rows.map((row) => `${row.role}:${row.content_type}`)).toEqual([
      'customer:text',
      'assistant:tool_call',
      'tool:tool_result',
      'assistant:text',
      'customer:text',
      'assistant:text',
    ]);
  });

  it('exécute en parallèle plusieurs outils demandés ensemble', async () => {
    const ctx = setup([
      {
        call: [
          { name: 'search_catalog', args: { query: 'chasselas', category: null } },
          { name: 'search_catalog', args: { query: 'gruyère', category: null } },
        ],
      },
      { say: 'Nous avons les deux.' },
    ]);
    await ctx.say('Chasselas et gruyère ?');
    const results = ctx.model.lastToolResults();
    expect(results.map((result) => result.products[0].product_id)).toEqual([
      PRODUCT_WINE,
      PRODUCT_CHEESE,
    ]);
  });

  it('retire les outils au dernier tour pour forcer une réponse', async () => {
    const loop = { call: [{ name: 'search_catalog', args: { query: 'x', category: null } }] };
    const ctx = setup([loop, loop, loop, loop, { say: 'Je n’ai rien trouvé.' }]);
    expect(await ctx.say('???')).toBe('Je n’ai rien trouvé.');
    expect(ctx.model.requests.at(-1)!.tools).toEqual([]);
    expect(ctx.model.requests.at(-2)!.tools).toHaveLength(3);
  });

  it('signale au modèle un outil inconnu ou des arguments invalides sans planter', async () => {
    const ctx = setup([
      {
        call: [
          { name: 'delete_database', args: {} },
          { name: 'create_payment_link', args: { items: [] } },
        ],
      },
      { say: 'Désolé.' },
    ]);
    await ctx.say('test');
    expect(ctx.model.lastToolResults().map((result) => result.error)).toEqual([
      'unknown_tool',
      'invalid_arguments',
    ]);
    expect(ctx.orders.rows).toHaveLength(0);
  });
});

describe('Agent : garde-fous du paiement', () => {
  const pay = (args: object = {}, quoteFirst = true): ScriptedTurn[] => [
    ...(quoteFirst
      ? [{ call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] }]
      : []),
    { call: [{ name: 'create_payment_link', args: paymentArgs(args) }] },
    { say: 'ok' },
  ];

  it('refuse l’alcool sans confirmation de majorité', async () => {
    const ctx = setup(pay({ age_confirmed: false }));
    await ctx.say('go');
    expect(ctx.model.lastToolResults().at(-1)!.error).toBe('age_confirmation_required');
    expect(ctx.orders.rows).toHaveLength(0);
  });

  it('ne demande pas de majorité pour un produit sans restriction', async () => {
    const ctx = setup(
      pay({ items: [{ product_id: PRODUCT_CHEESE, quantity: 1 }], age_confirmed: false }),
    );
    await ctx.say('go');
    expect(ctx.orders.rows[0]).toMatchObject({ requires_age_check: false, subtotal_cents: 1450 });
  });

  it('refuse un stock insuffisant ou un produit inconnu', async () => {
    const ctx = setup(
      pay({
        items: [
          { product_id: PRODUCT_WINE, quantity: 6 },
          { product_id: '99999999-9999-4999-8999-999999999999', quantity: 1 },
        ],
      }),
    );
    await ctx.say('go');
    expect(ctx.model.lastToolResults().at(-1)).toMatchObject({
      error: 'products_unavailable',
      products: [
        { name: 'Chasselas de Lavaux 2023', reason: 'seulement 5 en stock' },
        { name: null, reason: 'produit inconnu' },
      ],
    });
    expect(ctx.orders.rows).toHaveLength(0);
  });

  it('additionne les quantités d’un produit cité deux fois', async () => {
    const ctx = setup(
      pay({
        items: [
          { product_id: PRODUCT_WINE, quantity: 3 },
          { product_id: PRODUCT_WINE, quantity: 3 },
        ],
      }),
    );
    await ctx.say('go');
    expect(ctx.model.lastToolResults().at(-1)!.error).toBe('products_unavailable');
  });

  it('exige un téléphone valide quand aucun n’est connu', async () => {
    const ctx = setup(pay({ recipient_phone: '12' }));
    ctx.context.customer.phone = null;
    await ctx.say('go');
    expect(ctx.model.lastToolResults().at(-1)!.error).toBe('phone_required');
  });

  it('normalise le téléphone fourni par le client', async () => {
    const ctx = setup(pay({ recipient_phone: '0033 6 12 34 56 78' }));
    await ctx.say('go');
    expect(ctx.orders.rows[0]!.dropoff_phone).toBe('+33612345678');
  });

  it('redemande confirmation si aucun devis n’a été présenté', async () => {
    const ctx = setup(pay({}, false));
    await ctx.say('go');
    const result = ctx.model.lastToolResults().at(-1)!;
    expect(result.error).toBe('delivery_fee_changed');
    expect(result.total).toMatch(/57,00/);
    expect(ctx.orders.rows).toHaveLength(0);
  });

  it('refait un devis expiré : poursuit si les frais sont identiques', async () => {
    const ctx = setup([
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Total 57 CHF ?' },
      { call: [{ name: 'create_payment_link', args: paymentArgs() }] },
      { say: 'lien' },
    ]);
    await ctx.say('devis');
    ctx.setNow(new Date('2026-12-02T17:20:00Z')); // devis expiré à 17:15
    ctx.uber.createDeliveryQuote.mockResolvedValueOnce(
      uberQuote({ quoteId: 'dqt_2', expiresAt: '2026-12-02T17:35:00Z' }),
    );
    await ctx.say('oui');
    expect(ctx.uber.createDeliveryQuote).toHaveBeenCalledTimes(2);
    expect(ctx.orders.rows[0]).toMatchObject({ uber_quote_id: 'dqt_2', delivery_fee_cents: 900 });
  });

  it('refait un devis expiré : s’arrête si les frais ont changé', async () => {
    const ctx = setup([
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Total 57 CHF ?' },
      { call: [{ name: 'create_payment_link', args: paymentArgs() }] },
      { say: 'Les frais ont changé.' },
    ]);
    await ctx.say('devis');
    ctx.setNow(new Date('2026-12-02T17:20:00Z'));
    ctx.uber.createDeliveryQuote.mockResolvedValueOnce(
      uberQuote({ quoteId: 'dqt_2', feeCents: 1200, expiresAt: '2026-12-02T17:35:00Z' }),
    );
    await ctx.say('oui');
    const result = ctx.model.lastToolResults().at(-1)!;
    expect(result.error).toBe('delivery_fee_changed');
    expect(result.delivery_fee).toMatch(/12,00/);
    expect(ctx.orders.rows).toHaveLength(0);
  });

  it('refait un devis si l’adresse a changé depuis le récapitulatif', async () => {
    const ctx = setup(pay({ dropoff_address: 'Avenue de la Gare 5, 1003 Lausanne' }));
    await ctx.say('go');
    expect(ctx.uber.createDeliveryQuote).toHaveBeenCalledTimes(2);
    expect(ctx.model.lastToolResults().at(-1)!.error).toBeUndefined(); // mêmes frais -> commande créée
    expect(ctx.orders.rows[0]!.dropoff_address).toBe('Avenue de la Gare 5, 1003 Lausanne');
  });

  it('annule la commande si le lien de paiement ne peut pas être créé', async () => {
    const ctx = setup(pay(), {
      provider: {
        createCheckoutSession: async () => {
          throw new CheckoutUnavailableError('non configuré');
        },
      },
    });
    await ctx.say('go');
    expect(ctx.model.lastToolResults().at(-1)!.error).toBe('payment_unavailable');
    expect(ctx.orders.canceled).toEqual([{ id: 'order_1', reason: 'checkout_creation_failed' }]);
    expect(ctx.context.conversation.status).toBe('active');
  });
});

describe('Agent : devis de livraison', () => {
  it('explique une adresse non livrable', async () => {
    const ctx = setup([
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Cette adresse est hors zone.' },
    ]);
    ctx.uber.createDeliveryQuote.mockRejectedValueOnce(
      new UberDirectError('Too far', 400, 'address_undeliverable'),
    );
    await ctx.say('devis');
    expect(ctx.model.lastToolResults()[0]).toMatchObject({
      error: 'address_not_deliverable',
      reason: 'address_undeliverable',
    });
  });

  it('distingue une panne du service de livraison', async () => {
    const ctx = setup([
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Réessayons plus tard.' },
    ]);
    ctx.uber.createDeliveryQuote.mockRejectedValueOnce(new UberDirectError('down', 503, 'unknown'));
    await ctx.say('devis');
    expect(ctx.model.lastToolResults()[0]!.error).toBe('delivery_service_unavailable');
  });

  it('signale une boutique sans adresse de retrait', async () => {
    const ctx = setup([
      { call: [{ name: 'get_delivery_quote', args: { dropoff_address: ADDRESS } }] },
      { say: 'Je transmets.' },
    ]);
    ctx.context.merchant.pickup_address = null;
    await ctx.say('devis');
    expect(ctx.model.lastToolResults()[0]!.error).toBe('delivery_unavailable');
    expect(ctx.uber.createDeliveryQuote).not.toHaveBeenCalled();
  });
});
