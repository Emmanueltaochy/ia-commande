import type { RequestHandler, Response } from 'express';
import type { MerchantsRepository } from '../repositories/merchants.repository.js';
import type { MerchantRow } from '../types/database.js';

export interface AuthDeps {
  /** Vérifie un jeton d'accès Supabase et renvoie l'identifiant de l'utilisateur, ou null. */
  verifyAccessToken: (token: string) => Promise<string | null>;
  merchants: Pick<MerchantsRepository, 'findByOwnerUserId'>;
}

/**
 * Authentifie le commerçant connecté au dashboard à partir de son jeton Supabase
 * (`Authorization: Bearer …`). La boutique est déduite du jeton, jamais d'un paramètre
 * de la requête : un commerçant ne peut agir que sur la sienne.
 */
export function createRequireMerchant(deps: AuthDeps): RequestHandler {
  return async (req, res, next) => {
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
    if (!token) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    const userId = await deps.verifyAccessToken(token);
    if (!userId) {
      res.status(401).json({ error: 'invalid_token' });
      return;
    }
    const merchant = await deps.merchants.findByOwnerUserId(userId);
    if (!merchant) {
      res.status(403).json({ error: 'no_merchant' });
      return;
    }
    res.locals.merchant = merchant;
    next();
  };
}

export function currentMerchant(res: Response): MerchantRow {
  return res.locals.merchant as MerchantRow;
}
