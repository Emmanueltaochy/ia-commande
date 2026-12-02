import { z } from 'zod';
import type { Logger } from '../../../config/logger.js';
import { formatLocalTime, formatMoney } from '../../../lib/format.js';
import type { CheckoutService } from '../../orders/checkout.service.js';
import { quoteErrorResult } from './getDeliveryQuote.tool.js';
import type { AgentTool } from './types.js';

const argsSchema = z.object({
  items: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1)
    .max(50),
  dropoff_address: z.string().trim().min(8).max(300),
  recipient_name: z.string().trim().min(1).max(120),
  recipient_phone: z.string().trim().max(30).nullable(),
  dropoff_notes: z.string().trim().max(280).nullable(),
  age_confirmed: z.boolean(),
});

export function createCreatePaymentLinkTool(
  checkout: Pick<CheckoutService, 'createFromConversation'>,
  logger: Logger,
): AgentTool {
  return {
    definition: {
      name: 'create_payment_link',
      description:
        "Crée la commande et le lien de paiement sécurisé. À appeler UNIQUEMENT après que le client a confirmé le récapitulatif (articles, frais de livraison, total). Les prix et les frais sont recalculés côté serveur.",
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: 'Articles de la commande.',
            items: {
              type: 'object',
              properties: {
                product_id: {
                  type: 'string',
                  description: 'Identifiant `product_id` renvoyé par search_catalog.',
                },
                quantity: { type: 'integer', description: 'Quantité (1 ou plus).' },
              },
              required: ['product_id', 'quantity'],
              additionalProperties: false,
            },
          },
          dropoff_address: {
            type: 'string',
            description: 'Adresse de livraison, identique à celle du dernier devis.',
          },
          recipient_name: {
            type: 'string',
            description: 'Nom de la personne qui réceptionne la livraison.',
          },
          recipient_phone: {
            type: ['string', 'null'],
            description:
              'Téléphone du destinataire au format international (+33…, +41…), ou null pour utiliser celui déjà connu.',
          },
          dropoff_notes: {
            type: ['string', 'null'],
            description: 'Consignes pour le coursier (digicode, étage, interphone), ou null.',
          },
          age_confirmed: {
            type: 'boolean',
            description:
              "true seulement si le client a explicitement confirmé être majeur. Requis pour les produits soumis à vérification d'âge ; false sinon.",
          },
        },
        required: [
          'items',
          'dropoff_address',
          'recipient_name',
          'recipient_phone',
          'dropoff_notes',
          'age_confirmed',
        ],
        additionalProperties: false,
      },
    },

    async execute(args, context) {
      const parsed = argsSchema.safeParse(args);
      if (!parsed.success) {
        return {
          error: 'invalid_arguments',
          message: 'Vérifie les articles (identifiants issus de search_catalog) et l’adresse.',
        };
      }
      const input = parsed.data;
      const { merchant } = context;

      let result;
      try {
        result = await checkout.createFromConversation(context, {
          items: input.items.map((item) => ({ productId: item.product_id, quantity: item.quantity })),
          dropoffAddress: input.dropoff_address,
          recipientName: input.recipient_name,
          recipientPhone: input.recipient_phone,
          dropoffNotes: input.dropoff_notes,
          ageConfirmed: input.age_confirmed,
        });
      } catch (error) {
        return quoteErrorResult(error, logger);
      }

      switch (result.status) {
        case 'created':
          return {
            payment_url: result.checkoutUrl,
            order_number: result.order.order_number,
            subtotal: formatMoney(result.order.subtotal_cents, result.order.currency),
            delivery_fee: formatMoney(result.order.delivery_fee_cents, result.order.currency),
            total: formatMoney(result.order.total_cents, result.order.currency),
            estimated_arrival: result.order.estimated_dropoff_at
              ? formatLocalTime(result.order.estimated_dropoff_at, merchant.timezone)
              : null,
            link_valid_until: result.checkoutExpiresAt
              ? formatLocalTime(result.checkoutExpiresAt, merchant.timezone)
              : null,
            message: 'Envoie le lien tel quel au client. Le coursier part dès le paiement reçu.',
          };
        case 'products_unavailable':
          return {
            error: 'products_unavailable',
            products: result.problems,
            message: 'Certains articles ne sont plus disponibles. Informe le client et ajuste la commande.',
          };
        case 'age_confirmation_required':
          return {
            error: 'age_confirmation_required',
            message:
              "La commande contient un produit réservé aux majeurs. Demande au client de confirmer qu'il est majeur.",
          };
        case 'phone_required':
          return {
            error: 'phone_required',
            message: 'Demande un numéro de téléphone au format international pour le coursier.',
          };
        case 'shop_closed':
          return {
            error: 'shop_closed',
            message:
              "La boutique est fermée en ce moment : aucune commande ne peut partir. Indique la prochaine ouverture d'après les horaires et propose au client de revenir à ce moment-là.",
          };
        case 'delivery_fee_changed':
          return {
            error: 'delivery_fee_changed',
            delivery_fee: formatMoney(result.quote.feeCents, result.quote.currency),
            total: formatMoney(result.totalCents, result.quote.currency),
            estimated_arrival: formatLocalTime(result.quote.dropoffEta, merchant.timezone),
            message:
              'Les frais de livraison ont été recalculés. Annonce le nouveau total et redemande confirmation avant de rappeler cet outil.',
          };
        case 'payment_unavailable':
          return {
            error: 'payment_unavailable',
            message:
              "Le paiement en ligne n'est pas disponible pour le moment. Excuse-toi et indique que la boutique va reprendre contact.",
          };
      }
    },
  };
}
