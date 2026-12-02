import type { RequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { DeliveryUpdate } from '../src/repositories/deliveries.repository.js';
import type { WebhookClaim } from '../src/repositories/webhookEvents.repository.js';
import { DeliveryTrackingService } from '../src/services/orders/deliveryTracking.service.js';
import { signUberPayload } from '../src/services/uber/uberWebhookSignature.js';
import type { DeliveryRow } from '../src/types/database.js';
import { createUberWebhookHandler } from '../src/webhooks/uber.webhook.js';
import { silentLogger } from './helpers.js';

const SIGNING_KEY = 'whk_test';
const noop: RequestHandler = (_req, res) => void res.sendStatus(204);

function baseDelivery(): DeliveryRow {
  return {
    id: 'd1',
    order_id: 'o1',
    merchant_id: 'm1',
    uber_delivery_id: 'del_1',
    uber_quote_id: 'dqt_1',
    status: 'pending',
    fee_cents: 890,
    currency: 'EUR',
    tracking_url: null,
    courier_name: null,
    courier_phone: null,
    courier_vehicle_type: null,
    pickup_eta: null,
    dropoff_eta: null,
    picked_up_at: null,
    delivered_at: null,
    canceled_at: null,
    cancel_reason: null,
    last_notified_status: null,
    raw: null,
    created_at: '2026-12-02T12:00:00Z',
    updated_at: '2026-12-02T12:00:00Z',
  };
}

/** Faux dépôts en mémoire : on teste le vrai handler et le vrai service de suivi. */
function setup() {
  const state = {
    delivery: baseDelivery() as DeliveryRow | null,
    events: new Map<string, { id: string; processed: boolean; error?: string }>(),
    orderUpdates: [] as Array<{ orderId: string; status: string; timestamps: object }>,
  };
  const notifier = { notifyStatusChange: vi.fn(async () => {}) };

  const tracking = new DeliveryTrackingService({
    deliveries: {
      findByUberDeliveryId: async (id) =>
        state.delivery?.uber_delivery_id === id ? { ...state.delivery } : null,
      update: async (_id, changes: DeliveryUpdate) => {
        state.delivery = { ...state.delivery!, ...changes } as DeliveryRow;
      },
    },
    orders: {
      applyDeliveryProgress: async (orderId, status, timestamps = {}) => {
        state.orderUpdates.push({ orderId, status, timestamps });
      },
    },
    notifier,
    logger: silentLogger,
    now: () => new Date('2026-12-02T12:30:00Z'),
  });

  const handler = createUberWebhookHandler({
    resolveSigningKey: async (customerId) => (customerId === 'cus_1' ? SIGNING_KEY : null),
    webhookEvents: {
      claim: async (event): Promise<WebhookClaim> => {
        const existing = state.events.get(event.eventId);
        if (existing) {
          return existing.processed ? { outcome: 'duplicate' } : { outcome: 'process', id: existing.id };
        }
        state.events.set(event.eventId, { id: event.eventId, processed: false });
        return { outcome: 'process', id: event.eventId };
      },
      markProcessed: async (id) => {
        state.events.get(id)!.processed = true;
      },
      markFailed: async (id, reason) => {
        state.events.get(id)!.error = reason;
      },
    },
    tracking,
    logger: silentLogger,
  });

  const app = createApp({ logger: silentLogger, webhooks: { uber: handler, whatsapp: noop, whatsappVerify: noop, instagram: noop, stripe: noop, stripeConnect: noop },
  });
  return { app, state, notifier };
}

function statusEvent(id: string, status: string, extra: object = {}) {
  return {
    id,
    kind: 'event.delivery_status',
    customer_id: 'cus_1',
    delivery_id: 'del_1',
    status,
    data: {
      id: 'del_1',
      status,
      tracking_url: 'https://track.test/del_1',
      dropoff_eta: '2026-12-02T12:45:00Z',
      courier: { name: 'Sami', phone_number: '+41791112233', vehicle_type: 'bicycle' },
    },
    ...extra,
  };
}

function send(app: ReturnType<typeof setup>['app'], event: object, signature?: string) {
  const body = JSON.stringify(event);
  return request(app)
    .post('/webhooks/uber')
    .set('Content-Type', 'application/json')
    .set('x-uber-signature', signature ?? signUberPayload(body, SIGNING_KEY))
    .send(body);
}

describe('POST /webhooks/uber', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('refuse une signature invalide sans rien modifier', async () => {
    const res = await send(ctx.app, statusEvent('evt_1', 'pickup'), 'deadbeef');
    expect(res.status).toBe(401);
    expect(ctx.state.delivery!.status).toBe('pending');
    expect(ctx.state.events.size).toBe(0);
  });

  it('refuse une requête signée avec la clé d’un autre compte', async () => {
    const event = statusEvent('evt_1', 'pickup', { customer_id: 'cus_inconnu' });
    const res = await send(ctx.app, event);
    expect(res.status).toBe(401);
  });

  it('refuse un corps signé puis altéré', async () => {
    const signature = signUberPayload(JSON.stringify(statusEvent('evt_1', 'pickup')), SIGNING_KEY);
    const res = await send(ctx.app, statusEvent('evt_1', 'delivered'), signature);
    expect(res.status).toBe(401);
  });

  it('accepte aussi l’en-tête x-postmates-signature', async () => {
    const body = JSON.stringify(statusEvent('evt_1', 'pickup'));
    const res = await request(ctx.app)
      .post('/webhooks/uber')
      .set('Content-Type', 'application/json')
      .set('x-postmates-signature', signUberPayload(body, SIGNING_KEY))
      .send(body);
    expect(res.status).toBe(200);
  });

  it('applique un changement de statut, met à jour la commande et prévient le client', async () => {
    const res = await send(ctx.app, statusEvent('evt_1', 'pickup_complete'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, outcome: 'applied' });
    expect(ctx.state.delivery).toMatchObject({
      status: 'pickup_complete',
      tracking_url: 'https://track.test/del_1',
      courier_name: 'Sami',
      dropoff_eta: '2026-12-02T12:45:00Z',
      picked_up_at: '2026-12-02T12:30:00.000Z',
      last_notified_status: 'pickup_complete',
    });
    expect(ctx.state.orderUpdates).toEqual([{ orderId: 'o1', status: 'in_delivery', timestamps: {} }]);
    expect(ctx.notifier.notifyStatusChange).toHaveBeenCalledTimes(1);
    expect(ctx.notifier.notifyStatusChange.mock.calls[0]).toMatchObject([
      { status: 'pickup_complete', trackingUrl: 'https://track.test/del_1', courierName: 'Sami' },
    ]);
  });

  it('marque la commande livrée', async () => {
    await send(ctx.app, statusEvent('evt_1', 'delivered'));
    expect(ctx.state.delivery!.delivered_at).toBe('2026-12-02T12:30:00.000Z');
    expect(ctx.state.orderUpdates[0]).toEqual({
      orderId: 'o1',
      status: 'delivered',
      timestamps: { delivered_at: '2026-12-02T12:30:00.000Z' },
    });
  });

  it('passe la commande en échec de livraison si la course est annulée', async () => {
    await send(ctx.app, statusEvent('evt_1', 'canceled'));
    expect(ctx.state.delivery).toMatchObject({ status: 'canceled', cancel_reason: 'canceled' });
    expect(ctx.state.orderUpdates[0]!.status).toBe('delivery_failed');
    expect(ctx.notifier.notifyStatusChange).toHaveBeenCalledTimes(1);
  });

  it('ne traite pas deux fois le même événement', async () => {
    await send(ctx.app, statusEvent('evt_1', 'pickup'));
    const res = await send(ctx.app, statusEvent('evt_1', 'pickup'));
    expect(res.body).toEqual({ received: true, duplicate: true });
    expect(ctx.notifier.notifyStatusChange).toHaveBeenCalledTimes(1);
    expect(ctx.state.orderUpdates).toHaveLength(1);
  });

  it('ignore un statut arrivé en retard (pas de retour en arrière)', async () => {
    await send(ctx.app, statusEvent('evt_1', 'delivered'));
    const res = await send(ctx.app, statusEvent('evt_2', 'pickup'));
    expect(res.body.outcome).toBe('ignored');
    expect(ctx.state.delivery!.status).toBe('delivered');
    expect(ctx.notifier.notifyStatusChange).toHaveBeenCalledTimes(1);
  });

  it('ne notifie pas le client pour le statut « dropoff »', async () => {
    await send(ctx.app, statusEvent('evt_1', 'dropoff'));
    expect(ctx.state.delivery!.status).toBe('dropoff');
    expect(ctx.notifier.notifyStatusChange).not.toHaveBeenCalled();
  });

  it('répond 200 même si la notification échoue', async () => {
    ctx.notifier.notifyStatusChange.mockRejectedValueOnce(new Error('WhatsApp KO'));
    const res = await send(ctx.app, statusEvent('evt_1', 'pickup'));
    expect(res.status).toBe(200);
    expect(ctx.state.delivery).toMatchObject({ status: 'pickup', last_notified_status: null });
  });

  it('demande un nouvel envoi (503) si la course n’est pas encore connue, puis le traite', async () => {
    const saved = ctx.state.delivery;
    ctx.state.delivery = null;
    const first = await send(ctx.app, statusEvent('evt_1', 'pickup'));
    expect(first.status).toBe(503);

    ctx.state.delivery = saved;
    const second = await send(ctx.app, statusEvent('evt_1', 'pickup'));
    expect(second.body).toEqual({ received: true, outcome: 'applied' });
  });

  it('accuse réception des mises à jour de position sans les stocker', async () => {
    const res = await send(ctx.app, { id: 'evt_9', kind: 'event.courier_update', customer_id: 'cus_1' });
    expect(res.body).toEqual({ received: true, handled: false });
    expect(ctx.state.events.size).toBe(0);
  });

  it('rejette un corps non JSON', async () => {
    const res = await request(ctx.app)
      .post('/webhooks/uber')
      .set('Content-Type', 'application/json')
      .send('pas du json');
    expect(res.status).toBe(400);
  });
});
