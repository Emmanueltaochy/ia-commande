import type { Logger } from '../../config/logger.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { CustomerRow, MerchantRow, OrderRow } from '../../types/database.js';
import type { ChannelGateways } from './channelGateway.js';

export interface CustomerMessengerDeps {
  customers: Pick<CustomersRepository, 'findById'>;
  messages: Pick<MessagesRepository, 'insert'>;
  gateways: ChannelGateways;
  logger: Logger;
}

/**
 * Envoie à un client un message à l'initiative de la boutique (paiement reçu, étapes
 * de livraison, réponse manuelle), sur le canal où il a écrit.
 */
export class CustomerMessenger {
  constructor(private readonly deps: CustomerMessengerDeps) {}

  /** Renvoie false si le message n'a pas pu partir (canal non configuré, client introuvable). */
  async sendAboutOrder(order: OrderRow, merchant: MerchantRow, text: string): Promise<boolean> {
    const customer = await this.deps.customers.findById(order.customer_id);
    if (!customer) return false;
    if (!(await this.sendToCustomer(merchant, customer, text))) return false;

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

  /** Envoie un texte sur le canal du client. Renvoie false si ce canal n'est pas configuré. */
  async sendToCustomer(merchant: MerchantRow, customer: CustomerRow, text: string): Promise<boolean> {
    const gateway = this.deps.gateways[customer.channel];
    if (!gateway) {
      this.deps.logger.info(
        { customerId: customer.id, channel: customer.channel },
        'Message client non envoyé : canal non configuré',
      );
      return false;
    }
    await gateway.sendText(merchant, customer.channel_user_id, text);
    return true;
  }
}
