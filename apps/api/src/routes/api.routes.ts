import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import multer from 'multer';

export interface ApiHandlers {
  requireMerchant: RequestHandler;
  catalog: { preview: RequestHandler; commit: RequestHandler };
  payments: { onboarding: RequestHandler; status: RequestHandler };
  orders: { retryDelivery: RequestHandler };
}

/** Taille maximale d'un catalogue envoyé (PDF, photo, CSV). */
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** API du dashboard commerçant. Toutes les routes exigent un jeton Supabase valide. */
export function createApiRouter(handlers: ApiHandlers): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  });

  router.use(handlers.requireMerchant);

  router.post(
    '/catalog/import/preview',
    upload.single('file'),
    express.json({ limit: '2mb' }),
    handlers.catalog.preview,
  );
  router.post('/catalog/import/commit', express.json({ limit: '5mb' }), handlers.catalog.commit);

  router.post('/payments/onboarding', handlers.payments.onboarding);
  router.get('/payments/status', handlers.payments.status);

  router.post('/orders/:orderId/delivery', handlers.orders.retryDelivery);

  const uploadErrors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      res
        .status(tooLarge ? 413 : 400)
        .json({ error: tooLarge ? 'file_too_large' : 'invalid_upload' });
      return;
    }
    next(error);
  };
  router.use(uploadErrors);

  return router;
}
