import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '../config/logger.js';
import { AppError } from '../lib/errors.js';

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'not_found' });
};

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const appError = error instanceof AppError ? error : null;
    const status = appError?.statusCode ?? 500;
    logger.error({ err: error, method: req.method, path: req.path }, 'Erreur non gérée');
    // Les détails internes ne sortent jamais dans la réponse.
    res.status(status).json({ error: appError?.code ?? 'internal_error' });
  };
}
