import { z } from 'zod';
import type { Logger } from '../../../config/logger.js';
import { ConfigurationError, UberDirectError } from '../../../lib/errors.js';
import { formatLocalTime, formatMoney } from '../../../lib/format.js';
import type { DeliveryQuoteService } from '../../orders/deliveryQuote.service.js';
import type { AgentTool, ToolResult } from './types.js';

const argsSchema = z.object({
  dropoff_address: z.string().trim().min(8).max(300),
});

/** Traduit une erreur Uber en résultat exploitable par l'agent. */
export function quoteErrorResult(error: unknown, logger: Logger): ToolResult {
  if (error instanceof ConfigurationError) {
    logger.error({ err: error }, 'Devis impossible : configuration du commerçant incomplète');
    return {
      error: 'delivery_unavailable',
      message: "La livraison n'est pas disponible pour le moment. Propose de transmettre à la boutique.",
    };
  }
  if (error instanceof UberDirectError && !error.retryable) {
    return {
      error: 'address_not_deliverable',
      reason: error.uberCode,
      message:
        "Adresse introuvable ou hors zone de livraison. Fais vérifier l'adresse complète (numéro, rue, code postal, ville).",
    };
  }
  if (error instanceof UberDirectError) {
    logger.error({ err: error }, 'Devis impossible : Uber Direct indisponible');
    return {
      error: 'delivery_service_unavailable',
      message: 'Le service de livraison ne répond pas. Propose de réessayer dans quelques minutes.',
    };
  }
  throw error;
}

export function createGetDeliveryQuoteTool(
  quotes: Pick<DeliveryQuoteService, 'quoteForConversation'>,
  logger: Logger,
): AgentTool {
  return {
    definition: {
      name: 'get_delivery_quote',
      description:
        "Calcule les frais de livraison exacts et l'heure d'arrivée estimée du coursier pour une adresse. À appeler dès que le client a donné son adresse complète, et de nouveau si elle change.",
      parameters: {
        type: 'object',
        properties: {
          dropoff_address: {
            type: 'string',
            description: 'Adresse de livraison complète : numéro, rue, code postal, ville.',
          },
        },
        required: ['dropoff_address'],
        additionalProperties: false,
      },
    },

    async execute(args, context) {
      const parsed = argsSchema.safeParse(args);
      if (!parsed.success) {
        return { error: 'invalid_address', message: "Demande l'adresse de livraison complète." };
      }
      try {
        const quote = await quotes.quoteForConversation(context, parsed.data.dropoff_address);
        return {
          dropoff_address: quote.address,
          delivery_fee: formatMoney(quote.feeCents, quote.currency),
          estimated_arrival: formatLocalTime(quote.dropoffEta, context.merchant.timezone),
          valid_until: formatLocalTime(quote.expiresAt, context.merchant.timezone),
        };
      } catch (error) {
        return quoteErrorResult(error, logger);
      }
    },
  };
}
