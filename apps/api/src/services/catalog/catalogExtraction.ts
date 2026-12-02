/**
 * Contrat d'extraction d'un catalogue par IA, commun aux deux fournisseurs.
 * Le modèle renvoie des données brutes ; `CatalogImportService` les valide et les
 * convertit (prix en centimes, devise du commerçant) avant tout enregistrement.
 */
import { z } from 'zod';

export type CatalogSource =
  | { kind: 'text'; text: string }
  | { kind: 'image'; data: Buffer; mimeType: string }
  | { kind: 'pdf'; data: Buffer; filename: string };

export interface CatalogHints {
  currency: string;
  /** Type de commerce, pour lever les ambiguïtés (« rouge » chez un caviste ou un fleuriste). */
  vertical: string;
}

export const extractedCatalogSchema = z.object({
  products: z.array(
    z.object({
      name: z.string(),
      description: z.string().nullable(),
      category: z.string().nullable(),
      /** Prix TTC dans la devise du commerçant, en unités (24.5), ou null s'il est absent. */
      price: z.number().nullable(),
      sku: z.string().nullable(),
      stock_quantity: z.number().nullable(),
      contains_alcohol: z.boolean(),
    }),
  ),
});

export type ExtractedCatalog = z.infer<typeof extractedCatalogSchema>;
export type ExtractedProduct = ExtractedCatalog['products'][number];

/** Le même schéma en JSON Schema strict, pour les sorties structurées d'OpenAI. */
export const EXTRACTED_CATALOG_JSON_SCHEMA = {
  type: 'object',
  properties: {
    products: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: ['string', 'null'] },
          category: { type: ['string', 'null'] },
          price: { type: ['number', 'null'] },
          sku: { type: ['string', 'null'] },
          stock_quantity: { type: ['number', 'null'] },
          contains_alcohol: { type: 'boolean' },
        },
        required: [
          'name',
          'description',
          'category',
          'price',
          'sku',
          'stock_quantity',
          'contains_alcohol',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['products'],
  additionalProperties: false,
} as const;

export interface CatalogExtraction {
  products: ExtractedProduct[];
  /** Vrai si la réponse du modèle a été coupée : le catalogue extrait est incomplet. */
  truncated: boolean;
}

export interface CatalogExtractor {
  extract(source: CatalogSource, hints: CatalogHints): Promise<CatalogExtraction>;
}

export function catalogExtractionInstructions(hints: CatalogHints): string {
  return `Tu extrais le catalogue d'un commerce (${hints.vertical}) à partir du document fourni : liste de prix, carte, tableau, photo d'ardoise ou d'étiquettes.

Renvoie un produit par article vendu :
- name : nom du produit tel qu'un client le demanderait, avec le format ou le millésime s'ils distinguent deux articles (« Chasselas de Lavaux 2023 75 cl »).
- description : courte description si le document en donne une, sinon null.
- category : rubrique du document sous laquelle figure le produit (« Vins blancs », « Bouquets »), sinon null.
- price : prix de vente en ${hints.currency}, nombre décimal sans symbole (24.5). null si aucun prix n'est lisible.
- sku : référence ou code article s'il est indiqué, sinon null.
- stock_quantity : quantité en stock si elle est indiquée, sinon null.
- contains_alcohol : true pour toute boisson alcoolisée.

Règles :
- N'invente rien. Ne complète pas un prix, un nom ou un stock qui n'est pas dans le document.
- Un produit décliné en plusieurs formats ou tailles donne un produit par déclinaison.
- Ignore ce qui n'est pas un article à vendre : titres, horaires, adresses, mentions légales, totaux.
- Document sans aucun produit : renvoie une liste vide.`;
}
