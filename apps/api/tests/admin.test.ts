import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createAdminController } from '../src/controllers/admin.controller.js';
import { centsToDecimal, toCsv } from '../src/lib/csv.js';
import { createRequireAdmin, createRequireMerchant, createRequireUser } from '../src/middlewares/auth.js';
import type { MerchantBilling } from '../src/repositories/merchants.repository.js';
import { churnRate, computeRevenue } from '../src/services/admin/admin.service.js';
import { BillingService } from '../src/services/billing/billing.service.js';
import { merchant } from './fakes.js';
import { silentLogger } from './helpers.js';

describe('Revenu de la plateforme', () => {
  const overview = {
    merchants: { churned_30d: 1, subscribers_30d_ago: 20 },
    subscribers: [
      { plan: 'starter', currency: 'EUR' as const, merchants: 10 },
      { plan: 'pro', currency: 'EUR' as const, merchants: 4 },
      { plan: 'pro', currency: 'CHF' as const, merchants: 3 },
      { plan: 'multi', currency: 'CHF' as const, merchants: 1 },
    ],
    by_currency: [
      { currency: 'CHF' as const, fees_30d: 41_000, overage_month: 2_200 },
      { currency: 'EUR' as const, fees_30d: 95_000, overage_month: 12_000 },
    ],
  };

  it('estime le revenu récurrent au prix catalogue, par devise et sans conversion', () => {
    expect(computeRevenue(overview)).toEqual({
      revenue: [
        // 3 Pro à 299 CHF ; l'offre sur devis compte comme abonné mais pas dans le montant
        { currency: 'CHF', mrrSubscriptions: 89_700, transactionFees30d: 41_000, overageMonth: 2_200, subscribers: 4 },
        // 10 Starter à 129 € + 4 Pro à 229 €
        { currency: 'EUR', mrrSubscriptions: 220_600, transactionFees30d: 95_000, overageMonth: 12_000, subscribers: 14 },
      ],
      customPlanSubscribers: 1,
    });
  });

  it('calcule l’attrition seulement quand elle est mesurable', () => {
    expect(churnRate(overview.merchants)).toBe(0.05);
    expect(churnRate({ churned_30d: 0, subscribers_30d_ago: 0 })).toBeNull();
  });

  it('gère une plateforme sans aucun abonné', () => {
    expect(computeRevenue({ merchants: { churned_30d: 0, subscribers_30d_ago: 0 }, subscribers: [], by_currency: [] })).toEqual({
      revenue: [],
      customPlanSubscribers: 0,
    });
  });
});

describe('Dates d’abonnement (mesure de l’attrition)', () => {
  const NOW = new Date('2026-12-02T17:00:00Z');
  function setup(status: 'trialing' | 'active' | 'canceled') {
    const updates: Array<Partial<MerchantBilling>> = [];
    const m = merchant({ subscription_status: status, stripe_subscription_id: 'sub_1' });
    const service = new BillingService({
      stripe: {} as never,
      merchants: { findById: async () => m, findByStripeCustomerId: async () => m, updateBilling: async (_id, b) => void updates.push(b) },
      dashboardBaseUrl: 'https://app.test',
      logger: silentLogger,
      now: () => NOW,
    });
    const sync = (stripeStatus: string) =>
      service.syncSubscription({ id: 'sub_1', status: stripeStatus, customerId: 'cus_1', metadata: { merchant_id: 'm1', plan: 'pro' } });
    return { sync, updates };
  }

  it('date la souscription au premier passage à « actif », pas aux renouvellements', async () => {
    const first = setup('trialing');
    await first.sync('active');
    expect(first.updates[0]).toMatchObject({ subscribed_at: NOW.toISOString(), canceled_at: null });

    const renewal = setup('active');
    await renewal.sync('active');
    expect(renewal.updates[0]).not.toHaveProperty('subscribed_at');
  });

  it('date la résiliation une seule fois, et efface cette date si la boutique revient', async () => {
    const leaving = setup('active');
    await leaving.sync('canceled');
    expect(leaving.updates[0]).toMatchObject({ canceled_at: NOW.toISOString() });

    const alreadyGone = setup('canceled');
    await alreadyGone.sync('canceled');
    expect(alreadyGone.updates[0]).not.toHaveProperty('canceled_at');

    const back = setup('canceled');
    await back.sync('active');
    expect(back.updates[0]).toMatchObject({ subscribed_at: NOW.toISOString(), canceled_at: null });
  });
});

describe('Exports CSV', () => {
  it('produit un fichier lisible par un tableur francophone', () => {
    const csv = toCsv(['Boutique', 'Volume', 'Actif'], [['Cave "du" Lac; Genève', centsToDecimal(123_456), true], ['Fleurs\nB', centsToDecimal(0), false], [null, undefined, 3]]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Boutique;Volume;Actif',
      '"Cave ""du"" Lac; Genève";1234,56;oui',
      '"Fleurs\nB";0,00;non',
      ';;3',
      '',
    ]);
  });

  it('neutralise les cellules qui s’exécuteraient comme des formules', () => {
    const csv = toCsv(['Nom'], [['=HYPERLINK("http://pirate")'], ['+33123'], ['@cmd'], ['-5']]);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[1]).toBe(`"'=HYPERLINK(""http://pirate"")"`);
    expect(lines.slice(2, 5)).toEqual(["'+33123", "'@cmd", "'-5"]);
    // Un nombre négatif réel (type number) n'est pas altéré.
    expect(toCsv(['n'], [[-5]]).slice(1)).toBe('n\r\n-5\r\n');
  });
});

describe('Accès à l’espace admin', () => {
  function setup() {
    const admin = {
      overview: vi.fn(async () => ({ merchants: { total: 12 } })),
      merchants: vi.fn(async () => []),
      history: vi.fn(async () => []),
      merchantsCsv: vi.fn(async () => '﻿Boutique\r\nCave du Lac\r\n'),
      ordersCsv: vi.fn(async () => '﻿Boutique\r\n'),
    };
    const verifyAccessToken = async (token: string) => {
      const id = ({ 'jwt-admin': 'admin-1', 'jwt-commercant': 'user-a' } as Record<string, string>)[token];
      return id ? { id, email: `${id}@test.ch` } : null;
    };
    const auth = { verifyAccessToken, merchants: { findByOwnerUserId: async (id: string) => (id === 'user-a' ? merchant() : null) } };
    const noop = ((_req: unknown, res: { sendStatus: (c: number) => void }) => res.sendStatus(204)) as never;
    const app = createApp({
      logger: silentLogger,
      webhooks: { uber: noop, whatsapp: noop, whatsappVerify: noop, instagram: noop, stripe: noop, stripeConnect: noop },
      api: {
        requireAdmin: createRequireAdmin({ verifyAccessToken, isAdmin: async (id) => id === 'admin-1' }),
        admin: createAdminController(admin as never),
        requireUser: createRequireUser(auth),
        requireMerchant: createRequireMerchant(auth),
        setup: { createShop: noop, status: noop, integrations: noop, connectWhatsApp: noop, connectInstagram: noop, connectUber: noop },
        conversations: { reply: noop },
        billing: { checkout: noop, portal: noop },
        catalog: { preview: noop, commit: noop },
        payments: { onboarding: noop, status: noop },
        orders: { retryDelivery: noop },
      },
    });
    return { app, admin };
  }

  it('ouvre les indicateurs à un administrateur, même sans boutique', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/admin/overview').set('Authorization', 'Bearer jwt-admin');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ merchants: { total: 12 } });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('reste invisible pour un commerçant et pour un visiteur', async () => {
    const { app, admin } = setup();
    for (const path of ['/api/admin/overview', '/api/admin/merchants', '/api/admin/history', '/api/admin/export/merchants.csv', '/api/admin/export/orders.csv']) {
      expect((await request(app).get(path).set('Authorization', 'Bearer jwt-commercant')).status).toBe(404);
      expect((await request(app).get(path)).status).toBe(401);
    }
    expect(admin.overview).not.toHaveBeenCalled();
    expect(admin.merchantsCsv).not.toHaveBeenCalled();
  });

  it('sert les exports comme des fichiers à télécharger', async () => {
    const { app } = setup();
    const res = await request(app).get('/api/admin/export/merchants.csv').set('Authorization', 'Bearer jwt-admin');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="boutiques-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.text).toContain('Cave du Lac');
  });
});
