import { z } from 'zod';
import { formatMoney } from '../../../lib/format.js';
import type { ProductsRepository } from '../../../repositories/products.repository.js';
import type { AgentTool } from './types.js';

const argsSchema = z.object({
  query: z.string().max(200),
  category: z.string().max(100).nullable(),
});

const DESCRIPTION_MAX_LENGTH = 240;

export function createSearchCatalogTool(products: Pick<ProductsRepository, 'search'>): AgentTool {
  return {
    definition: {
      name: 'search_catalog',
      description:
        "Recherche des produits dans le catalogue de la boutique. À appeler avant de proposer ou d'ajouter un produit, une recherche par produit demandé. Renvoie prix, stock et identifiant.",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Nom ou description du produit recherché (ex. « chasselas », « bouquet de pivoines »). Chaîne vide pour lister une catégorie.',
          },
          category: {
            type: ['string', 'null'],
            description: 'Catégorie pour restreindre la recherche, ou null.',
          },
        },
        required: ['query', 'category'],
        additionalProperties: false,
      },
    },

    async execute(args, { merchant }) {
      const parsed = argsSchema.safeParse(args);
      if (!parsed.success) return { error: 'invalid_arguments' };

      const results = await products.search(merchant.id, parsed.data.query, {
        category: parsed.data.category,
      });
      if (results.length === 0) {
        return { products: [], note: 'Aucun produit ne correspond dans le catalogue.' };
      }
      return {
        products: results.map((product) => ({
          product_id: product.id,
          name: product.name,
          category: product.category,
          description:
            product.description && product.description.length > DESCRIPTION_MAX_LENGTH
              ? `${product.description.slice(0, DESCRIPTION_MAX_LENGTH)}…`
              : product.description,
          price: formatMoney(product.price_cents, product.currency),
          in_stock: product.stock_quantity === null || product.stock_quantity > 0,
          // null = stock non suivi
          stock_quantity: product.stock_quantity,
          requires_age_check: product.requires_age_check,
        })),
      };
    },
  };
}
