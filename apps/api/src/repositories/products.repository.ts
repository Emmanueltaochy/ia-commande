import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { Currency, ProductRow, ProductSearchResult } from '../types/database.js';

export interface ProductWrite {
  /** Présent pour mettre à jour un produit existant, absent pour en créer un. */
  id?: string;
  merchant_id: string;
  name: string;
  description: string | null;
  category: string | null;
  price_cents: number;
  currency: Currency;
  sku: string | null;
  stock_quantity: number | null;
  requires_age_check: boolean;
  source: 'manual' | 'ai_import';
}

export class ProductsRepository {
  constructor(private readonly db: Db) {}

  /** Recherche plein texte + tolérance aux fautes (fonction SQL `search_products`). */
  async search(
    merchantId: string,
    query: string,
    options: { category?: string | null; limit?: number } = {},
  ): Promise<ProductSearchResult[]> {
    const { data, error } = await this.db.rpc('search_products', {
      p_merchant_id: merchantId,
      p_query: query,
      p_category: options.category ?? null,
      p_limit: options.limit ?? 8,
    });
    if (error) throw new DatabaseError('products.search', error);
    return (data ?? []) as ProductSearchResult[];
  }

  async findByIds(merchantId: string, ids: string[]): Promise<ProductRow[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.db
      .from('products')
      .select('*')
      .eq('merchant_id', merchantId)
      .in('id', ids);
    if (error) throw new DatabaseError('products.findByIds', error);
    return (data ?? []) as ProductRow[];
  }

  /** Nom et référence de tous les produits, pour rapprocher un import du catalogue existant. */
  async listIdentifiers(
    merchantId: string,
  ): Promise<Array<{ id: string; name: string; sku: string | null }>> {
    const { data, error } = await this.db
      .from('products')
      .select('id, name, sku')
      .eq('merchant_id', merchantId)
      .limit(10_000);
    if (error) throw new DatabaseError('products.listIdentifiers', error);
    return (data ?? []) as Array<{ id: string; name: string; sku: string | null }>;
  }

  async insertMany(products: ProductWrite[]): Promise<void> {
    if (products.length === 0) return;
    const { error } = await this.db.from('products').insert(products);
    if (error) throw new DatabaseError('products.insertMany', error);
  }

  async updateMany(products: Array<ProductWrite & { id: string }>): Promise<void> {
    if (products.length === 0) return;
    const { error } = await this.db.from('products').upsert(products, { onConflict: 'id' });
    if (error) throw new DatabaseError('products.updateMany', error);
  }

  async count(merchantId: string): Promise<number> {
    const { count, error } = await this.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId);
    if (error) throw new DatabaseError('products.count', error);
    return count ?? 0;
  }
}
