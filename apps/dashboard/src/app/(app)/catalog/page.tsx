'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/AppProvider';
import { CatalogImport } from '@/components/CatalogImport';
import { money, plural } from '@/lib/format';
import { getSupabase } from '@/lib/supabase';
import type { Product } from '@/lib/types';

export default function CatalogPage() {
  const { merchant } = useApp();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: queryError } = await getSupabase()
      .from('products')
      .select('id, name, category, price_cents, currency, stock_quantity, is_available, requires_age_check')
      .eq('merchant_id', merchant.id)
      .order('category', { ascending: true, nullsFirst: false })
      .order('name', { ascending: true })
      .limit(2000);
    if (queryError) setError('Impossible de charger le catalogue. Rechargez la page.');
    else setProducts((data ?? []) as Product[]);
  }, [merchant.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const setAvailable = async (product: Product, available: boolean) => {
    setError(null);
    setProducts((list) => list?.map((item) => (item.id === product.id ? { ...item, is_available: available } : item)) ?? null);
    const { error: updateError } = await getSupabase()
      .from('products')
      .update({ is_available: available })
      .eq('id', product.id);
    if (updateError) {
      setError(`« ${product.name} » n'a pas pu être modifié. Réessayez.`);
      void load();
    }
  };

  return (
    <>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Catalogue</h1>
      <p className="mt-2 max-w-2xl text-bottle-soft">
        L’IA ne vend que ce qui figure ici, aux prix indiqués. Un produit masqué n’est plus proposé aux clients.
      </p>

      <div className="mt-6">
        <CatalogImport currency={merchant.currency} onImported={() => void load()} />
      </div>

      <section aria-labelledby="products-title" className="mt-10">
        <h2 id="products-title" className="border-b-2 border-bottle pb-2 font-display text-xl font-semibold">
          {products ? plural(products.length, 'produit', 'produits') : 'Produits'}
        </h2>
        {error && (
          <p role="alert" className="mt-3 text-tomato">
            {error}
          </p>
        )}
        {products === null && !error && <p className="mt-4 text-bottle-soft">Chargement du catalogue…</p>}
        {products?.length === 0 && (
          <p className="mt-4 text-bottle-soft">
            Votre catalogue est vide. Importez votre carte ci-dessus pour que l’IA puisse prendre des commandes.
          </p>
        )}
        {products && products.length > 0 && (
          <div className="overflow-x-auto">
            <table className="mt-2 w-full min-w-[560px] text-left">
              <thead className="text-sm text-bottle-soft">
                <tr>
                  <th className="py-2 pr-4 font-medium">Produit</th>
                  <th className="py-2 pr-4 font-medium">Catégorie</th>
                  <th className="py-2 pr-4 text-right font-medium">Prix</th>
                  <th className="py-2 pr-4 text-right font-medium">Stock</th>
                  <th className="py-2 pl-6 font-medium">Proposé aux clients</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => {
                  const soldOut = product.stock_quantity === 0;
                  return (
                    <tr key={product.id} className={`border-t border-rule ${product.is_available ? '' : 'text-bottle-soft'}`}>
                      <td className="py-2.5 pr-4 font-medium">
                        {product.name}
                        {product.requires_age_check && (
                          <span className="ml-2 rounded bg-amber-tint px-1.5 py-0.5 text-xs font-medium text-bottle">
                            18+
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4">{product.category ?? ''}</td>
                      <td className="py-2.5 pr-4 text-right">
                        {money(product.price_cents, product.currency)}
                      </td>
                      <td className={`py-2.5 pr-4 text-right ${soldOut ? 'font-semibold text-tomato' : ''}`}>
                        {product.stock_quantity === null ? 'non suivi' : soldOut ? 'rupture' : product.stock_quantity}
                      </td>
                      <td className="py-2.5 pl-6">
                        <label className="inline-flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={product.is_available}
                            onChange={(event) => void setAvailable(product, event.target.checked)}
                            className="h-5 w-5 accent-leaf"
                          />
                          {product.is_available ? 'Oui' : 'Masqué'}
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
