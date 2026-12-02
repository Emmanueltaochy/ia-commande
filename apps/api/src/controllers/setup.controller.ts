import type { RequestHandler } from 'express';
import { z } from 'zod';
import { currentMerchant, currentUser } from '../middlewares/auth.js';
import type { MerchantSetupService } from '../services/onboarding/merchantSetup.service.js';

const shopSchema = z.object({
  name: z.string().trim().min(2).max(80),
  vertical: z.enum(['caviste', 'fleuriste', 'epicerie_fine', 'fromager', 'chocolatier', 'pharmacie', 'autre']),
  country: z.enum(['FR', 'BE', 'CH']),
  pickupAddress: z.string().trim().min(8).max(300),
  pickupPhone: z.string().trim().min(6).max(30),
});

const whatsappSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,25}$/, 'identifiant numérique attendu'),
  accessToken: z.string().trim().min(20).max(1000),
});

const instagramSchema = z.object({ accessToken: z.string().trim().min(20).max(1000) });

const uberSchema = z.object({
  customerId: z.string().trim().min(8).max(100),
  clientId: z.string().trim().min(8).max(200),
  clientSecret: z.string().trim().min(8).max(500),
  webhookSigningKey: z.string().trim().min(8).max(500).nullish(),
});

const invalid = (res: Parameters<RequestHandler>[1], error: z.ZodError) =>
  res.status(400).json({ error: 'invalid_input', details: z.flattenError(error).fieldErrors });

export function createSetupController(
  setup: Pick<
    MerchantSetupService,
    'createShop' | 'connectWhatsApp' | 'connectInstagram' | 'connectUber' | 'integrations' | 'status'
  >,
) {
  /** POST /api/onboarding — crée la boutique du compte connecté. */
  const createShop: RequestHandler = async (req, res) => {
    const body = shopSchema.safeParse(req.body);
    if (!body.success) return void invalid(res, body.error);
    const merchant = await setup.createShop(currentUser(res), body.data);
    res.status(201).json({ id: merchant.id, name: merchant.name });
  };

  /** GET /api/setup — ce qu'il reste à configurer avant la première commande. */
  const status: RequestHandler = async (_req, res) => {
    res.json(await setup.status(currentMerchant(res)));
  };

  /** GET /api/integrations — état des connexions WhatsApp et Uber (sans secrets). */
  const integrations: RequestHandler = async (_req, res) => {
    res.json(await setup.integrations(currentMerchant(res)));
  };

  /** PUT /api/integrations/whatsapp */
  const connectWhatsApp: RequestHandler = async (req, res) => {
    const body = whatsappSchema.safeParse(req.body);
    if (!body.success) return void invalid(res, body.error);
    res.json(await setup.connectWhatsApp(currentMerchant(res), body.data));
  };

  /** PUT /api/integrations/instagram */
  const connectInstagram: RequestHandler = async (req, res) => {
    const body = instagramSchema.safeParse(req.body);
    if (!body.success) return void invalid(res, body.error);
    res.json(await setup.connectInstagram(currentMerchant(res), body.data));
  };

  /** PUT /api/integrations/uber */
  const connectUber: RequestHandler = async (req, res) => {
    const body = uberSchema.safeParse(req.body);
    if (!body.success) return void invalid(res, body.error);
    await setup.connectUber(currentMerchant(res), body.data);
    res.json({ connected: true });
  };

  return { createShop, status, integrations, connectWhatsApp, connectInstagram, connectUber };
}
