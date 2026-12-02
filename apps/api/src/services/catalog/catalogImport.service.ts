import { z } from 'zod';
import type { Logger } from '../../config/logger.js';
import { AppError } from '../../lib/errors.js';
import type { ProductsRepository, ProductWrite } from '../../repositories/products.repository.js';
import type { MerchantRow } from '../../types/database.js';
import type { CatalogExtractor, CatalogSource, ExtractedProduct } from './catalogExtraction.js';

export class CatalogImportError extends AppError {
  constructor(message: string, statusCode: number, code: string) {
    super(message, statusCode, code);
  }
}

/** Produit prêt à être relu par le commerçant, puis enregistré. */
export const importedProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable(),
  category: z.string().trim().max(100).nullable(),
  price_cents: z.number().int().min(0).max(100_000_000),
  sku: z.string().trim().min(1).max(100).nullable(),
  stock_quantity: z.number().int().min(0).max(1_000_000).nullable(),
  requires_age_check: z.boolean(),
});
export type ImportedProduct = z.infer<typeof importedProductSchema>;

export interface UploadedFile {
  data: Buffer;
  mimeType: string;
  filename: string;
}

export interface CatalogPreview {
  products: ImportedProduct[];
  /** Points à faire vérifier par le commerçant avant d'enregistrer. */
  warnings: string[];
}

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const TEXT_EXTENSIONS = /\.(csv|tsv|txt|md|json)$/i;
/** Au-delà, on refuse plutôt que de tronquer en silence. */
const MAX_TEXT_CHARS = 400_000;
/** Taille d'un lot de texte : assez petit pour que la réponse du modèle ne soit pas coupée. */
const CHUNK_CHARS = 8_000;
const MAX_PARALLEL_CHUNKS = 3;
export const MAX_IMPORT_PRODUCTS = 2_000;

/** Classe un fichier envoyé par le commerçant parmi les sources que l'IA sait lire. */
export function toCatalogSource(file: UploadedFile): CatalogSource {
  const mimeType = file.mimeType.split(';')[0]!.trim().toLowerCase();
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(file.filename)) {
    return { kind: 'pdf', data: file.data, filename: file.filename || 'catalogue.pdf' };
  }
  if (IMAGE_TYPES.has(mimeType)) {
    return { kind: 'image', data: file.data, mimeType };
  }
  if (mimeType.startsWith('text/') || mimeType === 'application/json' || TEXT_EXTENSIONS.test(file.filename)) {
    return { kind: 'text', text: file.data.toString('utf8') };
  }
  throw new CatalogImportError(
    'Format non pris en charge. Envoyez un PDF, une photo (JPEG, PNG, WebP) ou un fichier CSV / texte.',
    415,
    'unsupported_file_type',
  );
}

/** Découpe un texte en lots de lignes entières (une ligne de produit n'est jamais coupée). */
export function chunkText(text: string, maxChars = CHUNK_CHARS): string[] {
  const lines = text.split(/\r?\n/);
  // Dans un CSV, la ligne d'en-tête est répétée en tête de chaque lot pour garder le sens des colonnes.
  const header = lines.length > 1 && /[,;\t]/.test(lines[0]!) ? lines[0]! : null;
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;

  for (const line of lines) {
    if (size + line.length > maxChars && current.length > 0) {
      chunks.push(current.join('\n'));
      current = header ? [header] : [];
      size = header ? header.length : 0;
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.join('').trim()) chunks.push(current.join('\n'));
  return chunks;
}

const normalizeKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

export interface CatalogImportServiceDeps {
  extractor: CatalogExtractor;
  products: Pick<ProductsRepository, 'listIdentifiers' | 'insertMany' | 'updateMany'>;
  logger: Logger;
}

/**
 * Import de catalogue en deux temps : `preview` fait lire le document par l'IA et
 * renvoie une proposition, `commit` enregistre ce que le commerçant a validé.
 * Rien n'est écrit en base sans cette relecture.
 */
export class CatalogImportService {
  constructor(private readonly deps: CatalogImportServiceDeps) {}

  async preview(merchant: MerchantRow, source: CatalogSource): Promise<CatalogPreview> {
    const hints = { currency: merchant.currency, vertical: merchant.vertical };
    const warnings: string[] = [];
    let extracted: ExtractedProduct[] = [];
    let truncated = false;

    if (source.kind === 'text') {
      if (!source.text.trim()) {
        throw new CatalogImportError('Le fichier est vide.', 400, 'empty_file');
      }
      if (source.text.length > MAX_TEXT_CHARS) {
        throw new CatalogImportError(
          'Fichier trop volumineux pour un seul import. Découpez-le en plusieurs fichiers.',
          413,
          'file_too_large',
        );
      }
      const chunks = chunkText(source.text);
      for (let start = 0; start < chunks.length; start += MAX_PARALLEL_CHUNKS) {
        const batch = chunks.slice(start, start + MAX_PARALLEL_CHUNKS);
        const results = await Promise.all(
          batch.map((text) => this.deps.extractor.extract({ kind: 'text', text }, hints)),
        );
        for (const result of results) {
          extracted.push(...result.products);
          truncated ||= result.truncated;
        }
      }
    } else {
      const result = await this.deps.extractor.extract(source, hints);
      extracted = result.products;
      truncated = result.truncated;
    }

    if (truncated) {
      warnings.push(
        'Le document est trop long pour être lu en une fois : le catalogue extrait est incomplet. Importez-le en plusieurs parties.',
      );
    }

    const products: ImportedProduct[] = [];
    const seen = new Set<string>();
    let withoutPrice = 0;
    let invalid = 0;
    let duplicates = 0;

    for (const raw of extracted) {
      if (raw.price === null) {
        withoutPrice += 1;
        continue;
      }
      const candidate = importedProductSchema.safeParse({
        name: raw.name,
        description: raw.description?.trim() || null,
        category: raw.category?.trim() || null,
        price_cents: Math.round(raw.price * 100),
        sku: raw.sku?.trim() || null,
        stock_quantity:
          raw.stock_quantity === null ? null : Math.max(0, Math.round(raw.stock_quantity)),
        requires_age_check: raw.contains_alcohol,
      });
      if (!candidate.success) {
        invalid += 1;
        continue;
      }
      const key = candidate.data.sku
        ? `sku:${normalizeKey(candidate.data.sku)}`
        : `name:${normalizeKey(candidate.data.name)}`;
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      products.push(candidate.data);
    }

    if (withoutPrice > 0) warnings.push(`${withoutPrice} article(s) ignoré(s) : prix illisible ou absent.`);
    if (invalid > 0) warnings.push(`${invalid} article(s) ignoré(s) : données inexploitables.`);
    if (duplicates > 0) warnings.push(`${duplicates} doublon(s) retiré(s).`);
    if (products.length === 0 && warnings.length === 0) {
      warnings.push('Aucun produit trouvé dans ce document.');
    }
    if (products.length > MAX_IMPORT_PRODUCTS) {
      warnings.push(`Import limité aux ${MAX_IMPORT_PRODUCTS} premiers produits.`);
      products.length = MAX_IMPORT_PRODUCTS;
    }

    this.deps.logger.info(
      { merchantId: merchant.id, kind: source.kind, products: products.length, warnings: warnings.length },
      'Catalogue extrait par IA',
    );
    return { products, warnings };
  }

  /**
   * Enregistre les produits validés. Un produit déjà au catalogue (même référence, ou
   * à défaut même nom) est mis à jour au lieu d'être dupliqué.
   */
  async commit(
    merchant: MerchantRow,
    products: ImportedProduct[],
  ): Promise<{ created: number; updated: number }> {
    const existing = await this.deps.products.listIdentifiers(merchant.id);
    const bySku = new Map<string, string>();
    const byName = new Map<string, string>();
    for (const product of existing) {
      if (product.sku) bySku.set(normalizeKey(product.sku), product.id);
      byName.set(normalizeKey(product.name), product.id);
    }

    const toCreate: ProductWrite[] = [];
    const toUpdate = new Map<string, ProductWrite & { id: string }>();
    for (const product of products) {
      const row: ProductWrite = {
        merchant_id: merchant.id,
        name: product.name,
        description: product.description,
        category: product.category,
        price_cents: product.price_cents,
        currency: merchant.currency,
        sku: product.sku,
        stock_quantity: product.stock_quantity,
        requires_age_check: product.requires_age_check,
        source: 'ai_import',
      };
      const id =
        (product.sku && bySku.get(normalizeKey(product.sku))) || byName.get(normalizeKey(product.name));
      if (id) {
        toUpdate.set(id, { ...row, id });
      } else {
        toCreate.push(row);
        // Deux lignes identiques dans le même import ne créent qu'un produit.
        byName.set(normalizeKey(product.name), `pending:${toCreate.length}`);
        if (product.sku) bySku.set(normalizeKey(product.sku), `pending:${toCreate.length}`);
      }
    }
    for (const key of [...toUpdate.keys()]) {
      if (key.startsWith('pending:')) toUpdate.delete(key);
    }

    await this.deps.products.updateMany([...toUpdate.values()]);
    await this.deps.products.insertMany(toCreate);
    this.deps.logger.info(
      { merchantId: merchant.id, created: toCreate.length, updated: toUpdate.size },
      'Catalogue importé',
    );
    return { created: toCreate.length, updated: toUpdate.size };
  }
}
