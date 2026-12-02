import type { Request, RequestHandler, Response } from 'express';
import type { MerchantsRepository } from '../repositories/merchants.repository.js';
import type { MerchantRow } from '../types/database.js';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
}

export interface AuthDeps {
  /** Vérifie un jeton d'accès Supabase et renvoie l'utilisateur, ou null s'il est invalide. */
  verifyAccessToken: (token: string) => Promise<AuthenticatedUser | null>;
  merchants: Pick<MerchantsRepository, 'findByOwnerUserId'>;
}

async function authenticate(req: Request, res: Response, deps: AuthDeps): Promise<AuthenticatedUser | null> {
  const header = req.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
  if (!token) {
    res.status(401).json({ error: 'unauthenticated' });
    return null;
  }
  const user = await deps.verifyAccessToken(token);
  if (!user) {
    res.status(401).json({ error: 'invalid_token' });
    return null;
  }
  return user;
}

/** Exige un utilisateur connecté, qu'il ait déjà une boutique ou non (parcours d'inscription). */
export function createRequireUser(deps: AuthDeps): RequestHandler {
  return async (req, res, next) => {
    const user = await authenticate(req, res, deps);
    if (!user) return;
    res.locals.user = user;
    next();
  };
}

/**
 * Exige un commerçant connecté ET sa boutique. La boutique est déduite du jeton, jamais
 * d'un paramètre de la requête : un commerçant ne peut agir que sur la sienne.
 */
export function createRequireMerchant(deps: AuthDeps): RequestHandler {
  return async (req, res, next) => {
    const user = await authenticate(req, res, deps);
    if (!user) return;
    const merchant = await deps.merchants.findByOwnerUserId(user.id);
    if (!merchant) {
      res.status(403).json({ error: 'no_merchant' });
      return;
    }
    res.locals.user = user;
    res.locals.merchant = merchant;
    next();
  };
}

/**
 * Exige un administrateur de la plateforme (table `platform_admins`). Un commerçant,
 * même connecté, reçoit la même réponse qu'une route inexistante.
 */
export function createRequireAdmin(
  deps: Pick<AuthDeps, 'verifyAccessToken'> & { isAdmin: (userId: string) => Promise<boolean> },
): RequestHandler {
  return async (req, res, next) => {
    const user = await authenticate(req, res, { ...deps, merchants: { findByOwnerUserId: async () => null } });
    if (!user) return;
    if (!(await deps.isAdmin(user.id))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.locals.user = user;
    next();
  };
}

export function currentUser(res: Response): AuthenticatedUser {
  return res.locals.user as AuthenticatedUser;
}

export function currentMerchant(res: Response): MerchantRow {
  return res.locals.merchant as MerchantRow;
}
