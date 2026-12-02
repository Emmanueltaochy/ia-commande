import type { RequestHandler, Response } from 'express';
import type { AdminService } from '../services/admin/admin.service.js';

function sendCsv(res: Response, filename: string, csv: string): void {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(csv);
}

export function createAdminController(
  admin: Pick<AdminService, 'overview' | 'merchants' | 'history' | 'merchantsCsv' | 'ordersCsv'>,
) {
  const today = () => new Date().toISOString().slice(0, 10);

  /** GET /api/admin/overview — indicateurs de la plateforme. */
  const overview: RequestHandler = async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await admin.overview());
  };
  /** GET /api/admin/merchants — une ligne par boutique. */
  const merchants: RequestHandler = async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ merchants: await admin.merchants() });
  };
  /** GET /api/admin/history — évolution quotidienne (revenu récurrent, boutiques). */
  const history: RequestHandler = async (_req, res) => {
    res.json({ days: await admin.history() });
  };
  /** GET /api/admin/export/merchants.csv */
  const exportMerchants: RequestHandler = async (_req, res) => {
    sendCsv(res, `boutiques-${today()}.csv`, await admin.merchantsCsv());
  };
  /** GET /api/admin/export/orders.csv — sans donnée personnelle des clients finaux. */
  const exportOrders: RequestHandler = async (_req, res) => {
    sendCsv(res, `commandes-${today()}.csv`, await admin.ordersCsv());
  };

  return { overview, merchants, history, exportMerchants, exportOrders };
}
