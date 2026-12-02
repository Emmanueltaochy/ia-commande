import type { RequestHandler } from 'express';
import { z } from 'zod';
import { currentMerchant } from '../middlewares/auth.js';
import {
  CatalogImportError,
  importedProductSchema,
  MAX_IMPORT_PRODUCTS,
  toCatalogSource,
  type CatalogImportService,
} from '../services/catalog/catalogImport.service.js';

const textBodySchema = z.object({ text: z.string().min(1) });
const commitBodySchema = z.object({
  products: z.array(importedProductSchema).min(1).max(MAX_IMPORT_PRODUCTS),
});

export function createCatalogController(
  catalogImport: Pick<CatalogImportService, 'preview' | 'commit'>,
) {
  /**
   * POST /api/catalog/import/preview
   * Fichier (`multipart/form-data`, champ `file` : PDF, photo, CSV, texte) ou JSON
   * `{ "text": "…" }`. Renvoie les produits proposés par l'IA, sans rien enregistrer.
   */
  const preview: RequestHandler = async (req, res) => {
    const merchant = currentMerchant(res);
    let source;
    if (req.file) {
      source = toCatalogSource({
        data: req.file.buffer,
        mimeType: req.file.mimetype,
        filename: req.file.originalname,
      });
    } else {
      const body = textBodySchema.safeParse(req.body);
      if (!body.success) {
        throw new CatalogImportError('Envoyez un fichier ou un texte à analyser.', 400, 'missing_input');
      }
      source = { kind: 'text' as const, text: body.data.text };
    }
    res.json(await catalogImport.preview(merchant, source));
  };

  /**
   * POST /api/catalog/import/commit
   * `{ "products": [...] }` : la liste relue (et éventuellement corrigée) par le commerçant.
   */
  const commit: RequestHandler = async (req, res) => {
    const body = commitBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'invalid_products', details: z.flattenError(body.error) });
      return;
    }
    res.status(201).json(await catalogImport.commit(currentMerchant(res), body.data.products));
  };

  return { preview, commit };
}
