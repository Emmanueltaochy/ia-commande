import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { ProductRow, ProductSearchResult } from '../types/database.js';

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
}
