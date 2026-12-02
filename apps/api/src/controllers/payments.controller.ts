import type { RequestHandler } from 'express';
import { currentMerchant } from '../middlewares/auth.js';
import type { StripeConnectService } from '../services/stripe/stripeConnect.service.js';

export function createPaymentsController(
  connect: Pick<StripeConnectService, 'createOnboardingLink' | 'syncAccountStatus'>,
) {
  /** POST /api/payments/onboarding — lien vers le formulaire d'inscription Stripe. */
  const onboarding: RequestHandler = async (_req, res) => {
    res.json({ url: await connect.createOnboardingLink(currentMerchant(res)) });
  };

  /** GET /api/payments/status — état du compte Stripe du commerçant. */
  const status: RequestHandler = async (_req, res) => {
    res.json(await connect.syncAccountStatus(currentMerchant(res)));
  };

  return { onboarding, status };
}
