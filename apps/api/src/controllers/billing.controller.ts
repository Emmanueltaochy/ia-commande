import type { RequestHandler } from 'express';
import { z } from 'zod';
import { currentMerchant } from '../middlewares/auth.js';
import type { BillingService } from '../services/billing/billing.service.js';

const checkoutSchema = z.object({ plan: z.enum(['starter', 'pro']) });

export function createBillingController(
  billing: Pick<BillingService, 'createSubscriptionCheckout' | 'createPortalLink'>,
) {
  /** POST /api/billing/checkout — lien de souscription à une offre. */
  const checkout: RequestHandler = async (req, res) => {
    const body = checkoutSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'invalid_plan' });
      return;
    }
    res.json({ url: await billing.createSubscriptionCheckout(currentMerchant(res), body.data.plan) });
  };

  /** POST /api/billing/portal — lien vers la gestion de l'abonnement chez Stripe. */
  const portal: RequestHandler = async (_req, res) => {
    res.json({ url: await billing.createPortalLink(currentMerchant(res)) });
  };

  return { checkout, portal };
}
