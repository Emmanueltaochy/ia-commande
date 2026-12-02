import type { Logger } from '../../config/logger.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { MerchantRow, OrderRow } from '../../types/database.js';
import type { WhatsAppAccountResolver } from './whatsappAccountResolver.js';
import type { WhatsAppClient } from './whatsappClient.js';

export interface CustomerMessengerDeps {
  customers: Pick<CustomersRepository, 'findById'>;
  messages: Pick<MessagesRepository, 'insert'>;
  accounts: Pick<WhatsAppAccountResolver, 'forMerchant'>;
  whatsapp: Pick<WhatsAppClient, 'sendText'>;
  logger: Logger;
}

/**
 * Envoie au client d'une commande un message à l'initiative de la boutique
 * (paiement reçu, étapes de livraison), sur le canal où il a commandé.
 */
export class CustomerMessenger {
  constructor(private readonly deps: CustomerMessengerDeps) {}

  /** Renvoie false si le message n'a pas pu partir (canal non pris en charge, client introuvable). */
  async sendAboutOrder(order: OrderRow, merchant: MerchantRow, text: string): Promise<boolean> {
    const customer = await this.deps.customers.findById(order.customer_id);
    if (!customer) return false;
    if (customer.channel !== 'whatsapp') {
      this.deps.logger.info(
        { orderId: order.id, channel: customer.channel },
        'Message client non envoyé : canal non pris en charge',
      );
      return false;
    }

    const account = await this.deps.accounts.forMerchant(merchant);
    await this.deps.whatsapp.sendText(account, customer.channel_user_id, text);

    // Gardé dans le fil : l'agent sait où en est la commande si le client réécrit.
    if (order.conversation_id) {
      await this.deps.messages.insert({
        conversationId: order.conversation_id,
        merchantId: merchant.id,
        role: 'assistant',
        content: text,
      });
    }
    return true;
  }
}
