import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createCatalogController } from '../src/controllers/catalog.controller.js';
import { createOrdersController } from '../src/controllers/orders.controller.js';
import { createPaymentsController } from '../src/controllers/payments.controller.js';
import { createRequireMerchant, createRequireUser } from '../src/middlewares/auth.js';
import type { ProductWrite } from '../src/repositories/products.repository.js';
import {
  catalogExtractionInstructions,
  EXTRACTED_CATALOG_JSON_SCHEMA,
  extractedCatalogSchema,
  type CatalogExtraction,
  type CatalogSource,
  type ExtractedProduct,
} from '../src/services/catalog/catalogExtraction.js';
import {
  CatalogImportService,
  chunkText,
  toCatalogSource,
} from '../src/services/catalog/catalogImport.service.js';
import { merchant } from './fakes.js';
import { silentLogger } from './helpers.js';

const raw = (overrides: Partial<ExtractedProduct> = {}): ExtractedProduct => ({
  name: 'Chasselas de Lavaux 2023', description: null, category: 'Vins blancs', price: 24,
  sku: null, stock_quantity: null, contains_alcohol: true, ...overrides,
});

function setup(extraction: CatalogExtraction | ((source: CatalogSource) => CatalogExtraction)) {
  const extractor = {
    extract: vi.fn(async (source: CatalogSource) =>
      typeof extraction === 'function' ? extraction(source) : extraction,
    ),
  };
  const store = {
    existing: [] as Array<{ id: string; name: string; sku: string | null }>,
    inserted: [] as ProductWrite[],
    updated: [] as ProductWrite[],
  };
  const service = new CatalogImportService({
    extractor,
    products: {
      listIdentifiers: async () => store.existing,
      insertMany: async (rows) => void store.inserted.push(...rows),
      updateMany: async (rows) => void store.updated.push(...rows),
    },
    logger: silentLogger,
  });
  return { service, extractor, store };
}

describe('CatalogImportService.preview', () => {
  it('convertit les prix en centimes et marque l’alcool', async () => {
    const { service, extractor } = setup({
      products: [
        raw({ price: 24.5, sku: ' CH-01 ', stock_quantity: 12, description: '  Blanc sec ' }),
        raw({ name: 'Gruyère AOP', category: null, price: 14.999, contains_alcohol: false }),
      ],
      truncated: false,
    });
    const preview = await service.preview(merchant(), { kind: 'image', data: Buffer.from('x'), mimeType: 'image/jpeg' });
    expect(extractor.extract).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image' }), { currency: 'CHF', vertical: 'caviste' });
    expect(preview).toEqual({
      products: [
        { name: 'Chasselas de Lavaux 2023', description: 'Blanc sec', category: 'Vins blancs', price_cents: 2450, sku: 'CH-01', stock_quantity: 12, requires_age_check: true },
        { name: 'Gruyère AOP', description: null, category: null, price_cents: 1500, sku: null, stock_quantity: null, requires_age_check: false },
      ],
      warnings: [],
    });
  });

  it('écarte les articles sans prix, invalides ou en double, et l’explique', async () => {
    const { service } = setup({
      products: [raw(), raw({ name: 'chasselas de lavaux 2023 ' }), raw({ name: 'Mystère', price: null }), raw({ name: '  ' }), raw({ name: 'Négatif', price: -3 })],
      truncated: false,
    });
    const preview = await service.preview(merchant(), { kind: 'text', text: 'liste' });
    expect(preview.products.map((product) => product.name)).toEqual(['Chasselas de Lavaux 2023']);
    expect(preview.warnings).toEqual([
      '1 article(s) ignoré(s) : prix illisible ou absent.',
      '2 article(s) ignoré(s) : données inexploitables.',
      '1 doublon(s) retiré(s).',
    ]);
  });

  it('signale un document trop long pour être lu en entier', async () => {
    const { service } = setup({ products: [], truncated: true });
    const preview = await service.preview(merchant(), { kind: 'pdf', data: Buffer.from('x'), filename: 'c.pdf' });
    expect(preview.warnings[0]).toContain('incomplet');
  });

  it('découpe un long CSV en lots et fusionne les résultats', async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `Produit ${i};${i + 1},50;Catégorie`);
    const csv = ['nom;prix;categorie', ...lines].join('\n');
    const { service, extractor } = setup((source) => ({
      truncated: false,
      products: (source.kind === 'text' ? source.text.split('\n') : [])
        .filter((line) => line.startsWith('Produit'))
        .map((line) => raw({ name: line.split(';')[0]!, price: 1, contains_alcohol: false })),
    }));
    const preview = await service.preview(merchant(), { kind: 'text', text: csv });
    expect(extractor.extract.mock.calls.length).toBeGreaterThan(1);
    expect(preview.products).toHaveLength(400);
    for (const [source] of extractor.extract.mock.calls) {
      expect((source as { text: string }).text.startsWith('nom;prix;categorie')).toBe(true);
    }
  });

  it('refuse un fichier vide ou démesuré plutôt que de le tronquer', async () => {
    const { service, extractor } = setup({ products: [], truncated: false });
    await expect(service.preview(merchant(), { kind: 'text', text: '  \n ' })).rejects.toMatchObject({ statusCode: 400, code: 'empty_file' });
    await expect(service.preview(merchant(), { kind: 'text', text: 'x'.repeat(400_001) })).rejects.toMatchObject({ statusCode: 413 });
    expect(extractor.extract).not.toHaveBeenCalled();
  });
});

describe('CatalogImportService.commit', () => {
  const product = (overrides: object = {}) => ({
    name: 'Chasselas', description: null, category: null, price_cents: 2400, sku: null,
    stock_quantity: null, requires_age_check: true, ...overrides,
  });

  it('crée les nouveaux produits et met à jour ceux qui existent (référence, sinon nom)', async () => {
    const { service, store } = setup({ products: [], truncated: false });
    store.existing = [
      { id: 'p1', name: 'Chasselas', sku: null },
      { id: 'p2', name: 'Ancien nom', sku: 'GR-18' },
    ];
    const result = await service.commit(merchant(), [
      product({ name: 'chasselas', price_cents: 2600 }),
      product({ name: 'Gruyère AOP', sku: 'gr-18', requires_age_check: false }),
      product({ name: 'Pinot Noir' }),
      product({ name: 'pinot noir' }), // doublon dans le même import
    ]);
    expect(result).toEqual({ created: 1, updated: 2 });
    expect(store.updated.map((row) => [row.id, row.name, row.price_cents])).toEqual([
      ['p1', 'chasselas', 2600],
      ['p2', 'Gruyère AOP', 2400],
    ]);
    expect(store.inserted).toEqual([
      expect.objectContaining({ merchant_id: 'm1', name: 'Pinot Noir', currency: 'CHF', source: 'ai_import' }),
    ]);
    expect(store.inserted[0]).not.toHaveProperty('id');
  });
});

describe('Fichiers et schémas', () => {
  it('reconnaît PDF, photo et texte, et refuse le reste', () => {
    const file = (mimeType: string, filename: string) => ({ data: Buffer.from('a;b'), mimeType, filename });
    expect(toCatalogSource(file('application/pdf', 'carte.pdf')).kind).toBe('pdf');
    expect(toCatalogSource(file('application/octet-stream', 'CARTE.PDF')).kind).toBe('pdf');
    expect(toCatalogSource(file('image/jpeg', 'ardoise.jpg'))).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' });
    expect(toCatalogSource(file('text/csv; charset=utf-8', 'prix.csv'))).toEqual({ kind: 'text', text: 'a;b' });
    expect(toCatalogSource(file('application/octet-stream', 'prix.csv')).kind).toBe('text');
    expect(() => toCatalogSource(file('application/vnd.ms-excel', 'prix.xls'))).toThrow(/Format non pris en charge/);
  });

  it('ne coupe jamais une ligne en deux', () => {
    const text = Array.from({ length: 50 }, (_, i) => `ligne ${i}`).join('\n');
    const chunks = chunkText(text, 100);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('\n').split('\n')).toEqual(text.split('\n'));
  });

  it('garde alignés le schéma zod et le schéma JSON des sorties structurées', () => {
    const fields = Object.keys(extractedCatalogSchema.shape.products.element.shape);
    expect(EXTRACTED_CATALOG_JSON_SCHEMA.properties.products.items.required).toEqual(fields);
    expect(Object.keys(EXTRACTED_CATALOG_JSON_SCHEMA.properties.products.items.properties)).toEqual(fields);
    // Le schéma zod est accepté tel quel par l'aide de sortie structurée d'Anthropic.
    expect(() => zodOutputFormat(extractedCatalogSchema)).not.toThrow();
    expect(catalogExtractionInstructions({ currency: 'CHF', vertical: 'caviste' })).toContain('prix de vente en CHF');
  });
});

describe('API du dashboard', () => {
  function setup() {
    const catalogImport = {
      preview: vi.fn(async () => ({ products: [], warnings: ['Aucun produit trouvé dans ce document.'] })),
      commit: vi.fn(async () => ({ created: 1, updated: 0 })),
    };
    const fulfillment = { requestDelivery: vi.fn(async () => ({ status: 'failed' as const, reason: 'couriers_busy' })) };
    const connect = {
      createOnboardingLink: vi.fn(async () => 'https://connect.stripe.test/onboard'),
      syncAccountStatus: vi.fn(async () => ({ connected: true, chargesEnabled: true, payoutsEnabled: false })),
    };
    const noop = ((_req: unknown, res: { sendStatus: (c: number) => void }) => res.sendStatus(204)) as never;
    const auth = {
      verifyAccessToken: async (token: string) => {
        const id = ({ 'jwt-a': 'user-a', 'jwt-orphelin': 'user-x' } as Record<string, string>)[token];
        return id ? { id, email: `${id}@test.ch` } : null;
      },
      merchants: { findByOwnerUserId: async (userId: string) => (userId === 'user-a' ? merchant() : null) },
    };
    const app = createApp({
      logger: silentLogger,
      webhooks: { uber: noop, whatsapp: noop, whatsappVerify: noop, instagram: noop, stripe: noop, stripeConnect: noop },
      corsAllowedOrigins: ['https://app.test'],
      api: {
        requireUser: createRequireUser(auth),
        requireMerchant: createRequireMerchant(auth),
        setup: { createShop: noop, status: noop, integrations: noop, connectWhatsApp: noop, connectInstagram: noop, connectUber: noop },
        billing: { checkout: noop, portal: noop },
        requireAdmin: noop,
        admin: { overview: noop, merchants: noop, history: noop, exportMerchants: noop, exportOrders: noop },
        conversations: { reply: noop },
        catalog: createCatalogController(catalogImport),
        payments: createPaymentsController(connect),
        orders: createOrdersController({
          orders: {
            findById: async (id) =>
              id === '11111111-1111-4111-8111-111111111111'
                ? ({ id, merchant_id: 'm1' } as never)
                : id === '22222222-2222-4222-8222-222222222222'
                  ? ({ id, merchant_id: 'autre' } as never)
                  : null,
          },
          fulfillment,
        }),
      },
    });
    return { app, catalogImport, fulfillment, connect };
  }
  const auth = { Authorization: 'Bearer jwt-a' };

  it('exige un jeton valide rattaché à une boutique', async () => {
    const { app, catalogImport } = setup();
    expect((await request(app).post('/api/catalog/import/commit').send({})).status).toBe(401);
    expect((await request(app).get('/api/payments/status').set('Authorization', 'Bearer faux')).status).toBe(401);
    expect((await request(app).get('/api/payments/status').set('Authorization', 'Bearer jwt-orphelin')).status).toBe(403);
    expect(catalogImport.commit).not.toHaveBeenCalled();
  });

  it('analyse un fichier envoyé', async () => {
    const { app, catalogImport } = setup();
    const res = await request(app)
      .post('/api/catalog/import/preview')
      .set(auth)
      .attach('file', Buffer.from('nom;prix\nChasselas;24'), { filename: 'prix.csv', contentType: 'text/csv' });
    expect(res.status).toBe(200);
    expect(res.body.warnings).toHaveLength(1);
    expect(catalogImport.preview).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), {
      kind: 'text',
      text: 'nom;prix\nChasselas;24',
    });
  });

  it('analyse un texte collé, et refuse une requête sans contenu ou un format inconnu', async () => {
    const { app, catalogImport } = setup();
    await request(app).post('/api/catalog/import/preview').set(auth).send({ text: 'Chasselas 24 CHF' }).expect(200);
    expect(catalogImport.preview).toHaveBeenLastCalledWith(expect.anything(), { kind: 'text', text: 'Chasselas 24 CHF' });

    const empty = await request(app).post('/api/catalog/import/preview').set(auth).send({});
    expect(empty.status).toBe(400);
    expect(empty.body).toMatchObject({ error: 'missing_input' });

    const xls = await request(app)
      .post('/api/catalog/import/preview')
      .set(auth)
      .attach('file', Buffer.from('x'), { filename: 'prix.xls', contentType: 'application/vnd.ms-excel' });
    expect(xls.status).toBe(415);
    expect(xls.body.message).toContain('Format non pris en charge');
  });

  it('enregistre les produits validés et rejette des données invalides', async () => {
    const { app, catalogImport } = setup();
    const valid = { name: 'Chasselas', description: null, category: null, price_cents: 2400, sku: null, stock_quantity: null, requires_age_check: true };
    const ok = await request(app).post('/api/catalog/import/commit').set(auth).send({ products: [valid] });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ created: 1, updated: 0 });

    const ko = await request(app).post('/api/catalog/import/commit').set(auth).send({ products: [{ ...valid, price_cents: -1 }] });
    expect(ko.status).toBe(400);
    expect(catalogImport.commit).toHaveBeenCalledTimes(1);
  });

  it('expose l’inscription Stripe et l’état du compte', async () => {
    const { app } = setup();
    expect((await request(app).post('/api/payments/onboarding').set(auth)).body).toEqual({ url: 'https://connect.stripe.test/onboard' });
    expect((await request(app).get('/api/payments/status').set(auth)).body).toEqual({ connected: true, chargesEnabled: true, payoutsEnabled: false });
  });

  it('ne relance la livraison que pour ses propres commandes', async () => {
    const { app, fulfillment } = setup();
    const mine = await request(app).post('/api/orders/11111111-1111-4111-8111-111111111111/delivery').set(auth);
    expect(mine.status).toBe(502);
    expect(mine.body).toEqual({ error: 'delivery_failed', reason: 'couriers_busy' });

    for (const id of ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', 'pas-un-uuid']) {
      expect((await request(app).post(`/api/orders/${id}/delivery`).set(auth)).status).toBe(404);
    }
    expect(fulfillment.requestDelivery).toHaveBeenCalledTimes(1);
  });

  it('n’autorise en CORS que les origines déclarées', async () => {
    const { app } = setup();
    const allowed = await request(app).options('/api/payments/status').set('Origin', 'https://app.test');
    expect(allowed.status).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.test');
    const denied = await request(app).options('/api/payments/status').set('Origin', 'https://pirate.test');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
