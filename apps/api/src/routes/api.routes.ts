import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import multer from 'multer';

export interface ApiHandlers {
  requireUser: RequestHandler;
  requireMerchant: RequestHandler;
  setup: {
    createShop: RequestHandler;
    status: RequestHandler;
    integrations: RequestHandler;
    connectWhatsApp: RequestHandler;
    connectInstagram: RequestHandler;
    connectUber: RequestHandler;
  };
  conversations: { reply: RequestHandler };
  billing: { checkout: RequestHandler; portal: RequestHandler };
  requireAdmin: RequestHandler;
  admin: {
    overview: RequestHandler;
    merchants: RequestHandler;
    history: RequestHandler;
    exportMerchants: RequestHandler;
    exportOrders: RequestHandler;
  };
  catalog: { preview: RequestHandler; commit: RequestHandler };
  payments: { onboarding: RequestHandler; status: RequestHandler };
  orders: { retryDelivery: RequestHandler };
}

/** Taille maximale d'un catalogue envoyé (PDF, photo, CSV). */
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** API du dashboard commerçant. Toutes les routes exigent un jeton Supabase valide. */
// Les préflights CORS (OPTIONS) sont traités avant ce routeur : ils n'ont pas de jeton.
export function createApiRouter(handlers: ApiHandlers): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  });

  const json = express.json({ limit: '100kb' });

  // Seule route ouverte à un compte qui n'a pas encore de boutique.
  router.post('/onboarding', handlers.requireUser, json, handlers.setup.createShop);

  // Espace admin de la plateforme : son propre contrôle d'accès, indépendant des boutiques.
  const admin = Router();
  admin.use(handlers.requireAdmin);
  admin.get('/overview', handlers.admin.overview);
  admin.get('/merchants', handlers.admin.merchants);
  admin.get('/history', handlers.admin.history);
  admin.get('/export/merchants.csv', handlers.admin.exportMerchants);
  admin.get('/export/orders.csv', handlers.admin.exportOrders);
  router.use('/admin', admin);

  router.use(handlers.requireMerchant);

  router.get('/setup', handlers.setup.status);
  router.get('/integrations', handlers.setup.integrations);
  router.put('/integrations/whatsapp', json, handlers.setup.connectWhatsApp);
  router.put('/integrations/instagram', json, handlers.setup.connectInstagram);
  router.put('/integrations/uber', json, handlers.setup.connectUber);

  router.post('/conversations/:conversationId/messages', json, handlers.conversations.reply);

  router.post(
    '/catalog/import/preview',
    upload.single('file'),
    express.json({ limit: '2mb' }),
    handlers.catalog.preview,
  );
  router.post('/catalog/import/commit', express.json({ limit: '5mb' }), handlers.catalog.commit);

  router.post('/billing/checkout', json, handlers.billing.checkout);
  router.post('/billing/portal', handlers.billing.portal);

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
