import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { KeyedQueue } from '../src/lib/keyedQueue.js';
import { FALLBACK_REPLY, InboundMessageService } from '../src/services/messaging/inboundMessage.service.js';
import { CustomerMessenger } from '../src/services/messaging/customerMessenger.js';
import { signMetaPayload } from '../src/services/messaging/metaSignature.js';
import { WhatsAppClient } from '../src/services/messaging/whatsappClient.js';
import {
  buildDeliveryMessage,
  WhatsAppDeliveryNotifier,
} from '../src/services/messaging/whatsappDeliveryNotifier.js';
import type { ConversationRow, DeliveryRow, MerchantRow } from '../src/types/database.js';
import { WhatsAppGateway } from '../src/services/messaging/gateways.js';
import { fromWhatsApp, type InboundEvent } from '../src/services/messaging/inboundEvent.js';
import type { WhatsAppInboundMessage } from '../src/types/whatsapp.js';
import {
  createWhatsAppVerifyHandler,
  createWhatsAppWebhookHandler,
} from '../src/webhooks/whatsapp.webhook.js';
import { conversation, customer, FakeMessages, FakeOrders, merchant } from './fakes.js';
import { jsonResponse, silentLogger } from './helpers.js';

const ACCOUNT = { phoneNumberId: 'pn_1', accessToken: 'token' };

function setup(overrides: { merchant?: Partial<MerchantRow>; conversation?: Partial<ConversationRow> } = {}) {
  const merchantRow = merchant(overrides.merchant);
  const conversationRow = conversation(overrides.conversation);
  const messages = new FakeMessages();
  const whatsapp = {
    sendText: vi.fn(async () => 'wamid.out'),
    markAsReadAndTyping: vi.fn(async () => {}),
    downloadMedia: vi.fn(async () => ({ data: Buffer.from('media'), mimeType: 'audio/ogg' })),
  };
  const transcriber = { transcribe: vi.fn(async () => 'deux bouteilles de chasselas') };
  const imageReader = { describe: vi.fn(async () => '- 2 chasselas\n- 1 gruyère') };
  const agent = { reply: vi.fn(async (): Promise<string | null> => 'Bien sûr !') };
  const customers = { upsertFromChannel: vi.fn(async () => customer()) };
  const conversations = {
    getOrCreate: vi.fn(async () => conversationRow),
    update: vi.fn(async () => {}),
  };

  const service = new InboundMessageService({
    gateways: {
      whatsapp: new WhatsAppGateway(
        { findByWhatsAppPhoneNumberId: async (id) => (id === 'pn_1' ? merchantRow : null) },
        { forMerchant: async () => ACCOUNT },
        whatsapp,
      ),
    },
    customers,
    conversations,
    messages,
    transcriber,
    imageReader,
    agent,
    queue: new KeyedQueue(),
    logger: silentLogger,
    now: () => new Date('2026-12-02T17:00:00Z'),
  });

  const event = (message: Partial<WhatsAppInboundMessage>, phoneNumberId = 'pn_1'): InboundEvent =>
    fromWhatsApp({
      phoneNumberId,
      contactName: 'Léa',
      message: { id: 'wamid.1', from: '41790000000', timestamp: '1796230800', type: 'text', ...message },
    });

  return { service, event, messages, whatsapp, transcriber, imageReader, agent, customers, conversations };
}

describe('InboundMessageService', () => {
  it('enregistre un message texte, lance l’agent et répond', async () => {
    const ctx = setup();
    await ctx.service.enqueue(ctx.event({ text: { body: 'Bonjour' } }));

    expect(ctx.customers.upsertFromChannel).toHaveBeenCalledWith({
      merchantId: 'm1',
      channel: 'whatsapp',
      channelUserId: '41790000000',
      displayName: 'Léa',
      phone: '+41790000000',
    });
    expect(ctx.messages.rows[0]).toMatchObject({
      role: 'customer',
      content_type: 'text',
      content: 'Bonjour',
      external_message_id: 'wamid.1',
    });
    expect(ctx.whatsapp.markAsReadAndTyping).toHaveBeenCalledWith(ACCOUNT, 'wamid.1');
    expect(ctx.whatsapp.sendText).toHaveBeenCalledWith(ACCOUNT, '41790000000', 'Bien sûr !');
    expect(ctx.conversations.update).toHaveBeenCalledWith('conv1', {
      status: 'active',
      last_inbound_at: '2026-12-02T17:00:00.000Z',
      last_message_at: '2026-12-02T17:00:00.000Z',
    });
  });

  it('transcrit une note vocale avant de la confier à l’agent', async () => {
    const ctx = setup();
    await ctx.service.enqueue(
      ctx.event({ type: 'audio', audio: { id: 'media_1', mime_type: 'audio/ogg; codecs=opus', voice: true } }),
    );
    expect(ctx.whatsapp.downloadMedia).toHaveBeenCalledWith(ACCOUNT, 'media_1');
    expect(ctx.transcriber.transcribe).toHaveBeenCalledWith(
      { data: Buffer.from('media'), mimeType: 'audio/ogg; codecs=opus' },
      'fr',
    );
    expect(ctx.messages.rows[0]).toMatchObject({
      content_type: 'audio',
      content: '[Note vocale] deux bouteilles de chasselas',
      media_id: 'media_1',
    });
    expect(ctx.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('continue la conversation si la transcription échoue', async () => {
    const ctx = setup();
    ctx.transcriber.transcribe.mockRejectedValueOnce(new Error('Whisper KO'));
    await ctx.service.enqueue(ctx.event({ type: 'audio', audio: { id: 'media_1' } }));
    expect(ctx.messages.rows[0]!.content).toContain('transcription impossible');
    expect(ctx.whatsapp.sendText).toHaveBeenCalledTimes(1);
  });

  it('lit une photo pour un commerçant Pro', async () => {
    const ctx = setup();
    await ctx.service.enqueue(
      ctx.event({ type: 'image', image: { id: 'media_2', mime_type: 'image/jpeg', caption: 'Ma liste' } }),
    );
    expect(ctx.imageReader.describe).toHaveBeenCalledWith(
      { data: Buffer.from('media'), mimeType: 'image/jpeg' },
      'Ma liste',
    );
    expect(ctx.messages.rows[0]).toMatchObject({
      content_type: 'image',
      content: '[Photo] - 2 chasselas\n- 1 gruyère\nLégende du client : Ma liste',
    });
  });

  it('ne lit pas les photos sur l’offre Starter', async () => {
    const ctx = setup({ merchant: { plan: 'starter' } });
    await ctx.service.enqueue(ctx.event({ type: 'image', image: { id: 'media_2' } }));
    expect(ctx.whatsapp.downloadMedia).not.toHaveBeenCalled();
    expect(ctx.imageReader.describe).not.toHaveBeenCalled();
    expect(ctx.messages.rows[0]!.content).toContain('photo non lue');
    expect(ctx.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('transmet une position partagée et une réponse à un bouton', async () => {
    const ctx = setup();
    await ctx.service.enqueue(
      ctx.event({ id: 'w1', type: 'location', location: { latitude: 46.2, longitude: 6.14, address: 'Rue X 1' } }),
    );
    await ctx.service.enqueue(
      ctx.event({ id: 'w2', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'yes', title: 'Oui' } } }),
    );
    expect(ctx.messages.rows.filter((row) => row.role === 'customer').map((row) => row.content)).toEqual([
      '[Position partagée] Rue X 1 (46.2, 6.14)',
      'Oui',
    ]);
  });

  it('ignore un message déjà traité (webhook rejoué)', async () => {
    const ctx = setup();
    await ctx.service.enqueue(ctx.event({ text: { body: 'Bonjour' } }));
    await ctx.service.enqueue(ctx.event({ text: { body: 'Bonjour' } }));
    expect(ctx.agent.reply).toHaveBeenCalledTimes(1);
    expect(ctx.whatsapp.sendText).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pause globale du commerçant', { merchant: { ai_paused: true } }],
    ['pause sur ce fil', { conversation: { ai_paused: true } }],
    ['reprise en main humaine', { conversation: { status: 'human_handoff' as const } }],
    ['abonnement résilié', { merchant: { subscription_status: 'canceled' as const } }],
  ])('enregistre le message sans répondre : %s', async (_label, overrides) => {
    const ctx = setup(overrides);
    await ctx.service.enqueue(ctx.event({ text: { body: 'Bonjour' } }));
    expect(ctx.messages.rows).toHaveLength(1);
    expect(ctx.agent.reply).not.toHaveBeenCalled();
    expect(ctx.whatsapp.sendText).not.toHaveBeenCalled();
    expect(ctx.whatsapp.markAsReadAndTyping).not.toHaveBeenCalled();
  });

  it('ne répond pas aux réactions ni aux numéros inconnus', async () => {
    const ctx = setup();
    await ctx.service.enqueue(ctx.event({ type: 'reaction' }));
    await ctx.service.enqueue(ctx.event({ text: { body: 'x' } }, 'pn_inconnu'));
    expect(ctx.messages.rows).toHaveLength(0);
    expect(ctx.whatsapp.sendText).not.toHaveBeenCalled();
  });

  it.each([
    ['plante', () => Promise.reject(new Error('OpenAI KO'))],
    ['ne produit rien', () => Promise.resolve(null)],
  ])('envoie un message d’excuse si l’agent %s', async (_label, behaviour) => {
    const ctx = setup();
    ctx.agent.reply.mockImplementationOnce(behaviour);
    await ctx.service.enqueue(ctx.event({ text: { body: 'Bonjour' } }));
    expect(ctx.whatsapp.sendText).toHaveBeenCalledWith(ACCOUNT, '41790000000', FALLBACK_REPLY);
    expect(ctx.messages.rows.at(-1)).toMatchObject({ role: 'assistant', content: FALLBACK_REPLY });
  });

  it('traite dans l’ordre les messages rapprochés d’un même client', async () => {
    const ctx = setup();
    const order: string[] = [];
    ctx.agent.reply.mockImplementation(async () => {
      const last = ctx.messages.rows.filter((row) => row.role === 'customer').at(-1)!.content!;
      order.push(`début ${last}`);
      await new Promise((resolve) => setTimeout(resolve, last === 'un' ? 30 : 0));
      order.push(`fin ${last}`);
      return 'ok';
    });
    await Promise.all([
      ctx.service.enqueue(ctx.event({ id: 'w1', text: { body: 'un' } })),
      ctx.service.enqueue(ctx.event({ id: 'w2', text: { body: 'deux' } })),
    ]);
    expect(order).toEqual(['début un', 'fin un', 'début deux', 'fin deux']);
  });
});

describe('Webhook WhatsApp', () => {
  const SECRET = 'app_secret';
  let dispatched: InboundEvent[];
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    dispatched = [];
    const noop = (_req: unknown, res: { sendStatus: (code: number) => void }) => res.sendStatus(204);
    app = createApp({
      logger: silentLogger,
      webhooks: {
        uber: noop as never,
        instagram: noop as never,
        stripe: noop as never,
        stripeConnect: noop as never,
        whatsappVerify: createWhatsAppVerifyHandler({ verifyToken: 'verify_me' }),
        whatsapp: createWhatsAppWebhookHandler({
          appSecret: SECRET,
          verifyToken: 'verify_me',
          dispatch: async (event) => void dispatched.push(event),
          logger: silentLogger,
        }),
      },
    });
  });

  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba_1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '41220000000', phone_number_id: 'pn_1' },
              contacts: [{ wa_id: '41790000000', profile: { name: 'Léa' } }],
              messages: [
                { id: 'wamid.1', from: '41790000000', timestamp: '1', type: 'text', text: { body: 'Bonjour' } },
                { id: 'wamid.2', from: '41790000000', timestamp: '2', type: 'audio', audio: { id: 'm1' } },
              ],
            },
          },
          // Accusés de distribution : pas de message, rien à traiter
          { field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: 'x', phone_number_id: 'pn_1' }, statuses: [{}] } },
        ],
      },
    ],
  };

  const post = (body: string, signature = signMetaPayload(body, SECRET)) =>
    request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .send(body);

  it('répond au défi de vérification de Meta', async () => {
    const ok = await request(app)
      .get('/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify_me', 'hub.challenge': '12345' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('12345');

    const ko = await request(app)
      .get('/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'mauvais', 'hub.challenge': '12345' });
    expect(ko.status).toBe(403);
  });

  it('accuse réception et transmet chaque message entrant', async () => {
    const res = await post(JSON.stringify(payload));
    expect(res.status).toBe(200);
    expect(dispatched.map((event) => [event.accountId, event.contactName, event.messageId])).toEqual([
      ['pn_1', 'Léa', 'wamid.1'],
      ['pn_1', 'Léa', 'wamid.2'],
    ]);
  });

  it('refuse une signature invalide', async () => {
    const res = await post(JSON.stringify(payload), 'sha256=00');
    expect(res.status).toBe(401);
    expect(dispatched).toHaveLength(0);
  });

  it('refuse un corps altéré après signature', async () => {
    const signature = signMetaPayload(JSON.stringify(payload), SECRET);
    const res = await post(JSON.stringify({ ...payload, extra: true }), signature);
    expect(res.status).toBe(401);
  });

  it('ignore les événements d’un autre produit Meta', async () => {
    const res = await post(JSON.stringify({ ...payload, object: 'instagram' }));
    expect(res.status).toBe(200);
    expect(dispatched).toHaveLength(0);
  });
});

describe('WhatsAppClient', () => {
  it('envoie un texte au bon numéro et tronque au-delà de la limite', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ messages: [{ id: 'wamid.out' }] }));
    const client = new WhatsAppClient({
      graphApiVersion: 'v21.0',
      logger: silentLogger,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(await client.sendText(ACCOUNT, '41790000000', 'x'.repeat(5000))).toBe('wamid.out');

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v21.0/pn_1/messages');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ messaging_product: 'whatsapp', to: '41790000000', type: 'text' });
    expect(body.text.body).toHaveLength(4096);
  });

  it('télécharge un média en deux temps avec le jeton', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('/media_1')
        ? jsonResponse({ url: 'https://cdn.test/file', mime_type: 'audio/ogg' })
        : new Response(Buffer.from('audio-bytes')),
    );
    const client = new WhatsAppClient({
      graphApiVersion: 'v21.0',
      logger: silentLogger,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const media = await client.downloadMedia(ACCOUNT, 'media_1');
    expect(media).toEqual({ data: Buffer.from('audio-bytes'), mimeType: 'audio/ogg' });
    const [, init] = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token');
  });

  it('remonte les erreurs de l’API Meta', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: { message: 'Token expiré', code: 190 } }, 401));
    const client = new WhatsAppClient({
      graphApiVersion: 'v21.0',
      logger: silentLogger,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    await expect(client.sendText(ACCOUNT, '41', 'x')).rejects.toMatchObject({
      httpStatus: 401,
      metaCode: 190,
      message: 'Token expiré',
    });
  });
});

describe('Notifications de livraison WhatsApp', () => {
  const m = merchant();
  const order = { order_number: 42 };

  it('rédige un message par étape, avec suivi et heure locale', () => {
    const info = { trackingUrl: 'https://track.test/1', dropoffEta: '2026-12-02T17:38:00Z', courierName: 'Sami' };
    expect(buildDeliveryMessage('pickup', info, order, m)).toBe(
      '🛵 Sami, votre coursier, est en route vers Cave du Lac pour récupérer votre commande n°42.\nSuivi en direct : https://track.test/1',
    );
    expect(buildDeliveryMessage('pickup_complete', info, order, m)).toBe(
      '📦 Votre commande n°42 est en chemin ! Arrivée estimée vers 18:38.\nSuivi en direct : https://track.test/1',
    );
    expect(buildDeliveryMessage('delivered', info, order, m)).toContain('a été livrée');
    expect(buildDeliveryMessage('canceled', info, order, m)).toContain("n'a pas pu aboutir");
    expect(buildDeliveryMessage('dropoff', info, order, m)).toBeNull();
  });

  it('envoie le message au client et le garde dans le fil', async () => {
    const orders = new FakeOrders();
    const created = await orders.create({
      merchant_id: 'm1', customer_id: 'c1', conversation_id: 'conv1', channel: 'whatsapp',
      items: [], currency: 'CHF', subtotal_cents: 0, delivery_fee_cents: 0, total_cents: 0,
      application_fee_cents: 0, dropoff_name: null, dropoff_phone: null, dropoff_address: 'x',
      dropoff_notes: null, requires_age_check: false, uber_quote_id: null,
      uber_quote_expires_at: null, estimated_dropoff_at: null,
    });
    const messages = new FakeMessages();
    const sendText = vi.fn(async () => 'wamid.out');
    const messenger = new CustomerMessenger({
      customers: { findById: async () => customer() },
      messages,
      gateways: {
        whatsapp: new WhatsAppGateway(
          { findByWhatsAppPhoneNumberId: async () => m },
          { forMerchant: async () => ACCOUNT },
          { sendText, markAsReadAndTyping: async () => {}, downloadMedia: async () => ({ data: Buffer.alloc(0), mimeType: '' }) },
        ),
      },
      logger: silentLogger,
    });
    const notifier = new WhatsAppDeliveryNotifier({
      orders,
      merchants: { findById: async () => m },
      messenger,
    });
    await notifier.notifyStatusChange({
      delivery: { order_id: created.id } as DeliveryRow,
      status: 'delivered',
      trackingUrl: null,
      dropoffEta: null,
      courierName: null,
    });
    expect(sendText).toHaveBeenCalledWith(ACCOUNT, '41790000000', expect.stringContaining('n°1 a été livrée'));
    expect(messages.rows[0]).toMatchObject({ conversation_id: 'conv1', role: 'assistant' });
  });
});
