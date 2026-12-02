import type { Logger } from '../../config/logger.js';
import { AppError } from '../../lib/errors.js';
import type { ConversationsRepository } from '../../repositories/conversations.repository.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { MerchantRow } from '../../types/database.js';
import type { CustomerMessenger } from './customerMessenger.js';

export class InboxError extends AppError {}

/** Durée pendant laquelle WhatsApp et Instagram autorisent une réponse libre au client. */
const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface InboxServiceDeps {
  conversations: Pick<ConversationsRepository, 'findById' | 'update'>;
  customers: Pick<CustomersRepository, 'findById'>;
  messages: Pick<MessagesRepository, 'insert'>;
  messenger: Pick<CustomerMessenger, 'sendToCustomer'>;
  logger: Logger;
  now?: () => Date;
}

/** Réponse manuelle du commerçant à un client, depuis le dashboard. */
export class InboxService {
  constructor(private readonly deps: InboxServiceDeps) {}

  /**
   * Envoie la réponse du commerçant et met l'IA en pause sur ce fil : quand il reprend
   * la main, l'agent ne doit pas répondre par-dessus lui. Il la réactive depuis le fil.
   */
  async reply(merchant: MerchantRow, conversationId: string, text: string): Promise<void> {
    const conversation = await this.deps.conversations.findById(conversationId);
    // Même réponse pour un fil inconnu et pour celui d'une autre boutique.
    if (!conversation || conversation.merchant_id !== merchant.id) {
      throw new InboxError('Conversation introuvable.', 404, 'conversation_not_found');
    }
    const now = this.deps.now?.() ?? new Date();
    const lastInbound = conversation.last_inbound_at ? new Date(conversation.last_inbound_at) : null;
    if (!lastInbound || now.getTime() - lastInbound.getTime() > REPLY_WINDOW_MS) {
      throw new InboxError(
        'Ce client n’a pas écrit depuis plus de 24 heures : la messagerie n’autorise plus de réponse tant qu’il ne vous a pas réécrit.',
        409,
        'outside_reply_window',
      );
    }
    const customer = await this.deps.customers.findById(conversation.customer_id);
    if (!customer) throw new InboxError('Client introuvable.', 404, 'customer_not_found');

    const delivered = await this.deps.messenger.sendToCustomer(merchant, customer, text);
    if (!delivered) {
      throw new InboxError('Ce canal ne permet pas encore de répondre depuis le dashboard.', 409, 'channel_not_supported');
    }

    await this.deps.messages.insert({
      conversationId: conversation.id,
      merchantId: merchant.id,
      role: 'merchant',
      content: text,
    });
    await this.deps.conversations.update(conversation.id, {
      ai_paused: true,
      last_message_at: now.toISOString(),
    });
    this.deps.logger.info({ conversationId: conversation.id }, 'Réponse manuelle du commerçant envoyée');
  }
}
