import type { Logger } from '../../config/logger.js';
import { normalizePhone } from '../../lib/format.js';
import type { KeyedQueue } from '../../lib/keyedQueue.js';
import type { ConversationsRepository } from '../../repositories/conversations.repository.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { MerchantRow, MessageContentType } from '../../types/database.js';
import type { InboundWhatsAppEvent, WhatsAppInboundMessage } from '../../types/whatsapp.js';
import type { AgentService } from '../ai/agent.service.js';
import type { ImageReader, Transcriber } from '../ai/ports.js';
import type { WhatsAppAccountResolver } from './whatsappAccountResolver.js';
import type { WhatsAppAccount, WhatsAppClient } from './whatsappClient.js';

export const FALLBACK_REPLY =
  "Désolé, j'ai un petit souci technique. Pouvez-vous renvoyer votre message dans un instant ?";

/** Types de messages qui n'appellent aucune réponse. */
const SILENT_TYPES = new Set(['reaction', 'sticker', 'system', 'unsupported']);

interface NormalizedContent {
  contentType: MessageContentType;
  content: string;
  mediaId?: string;
  mediaMimeType?: string;
}

export interface InboundMessageServiceDeps {
  merchants: Pick<MerchantsRepository, 'findByWhatsAppPhoneNumberId'>;
  customers: Pick<CustomersRepository, 'upsertFromChannel'>;
  conversations: Pick<ConversationsRepository, 'getOrCreate' | 'update'>;
  messages: Pick<MessagesRepository, 'existsByExternalId' | 'insert'>;
  whatsapp: Pick<WhatsAppClient, 'sendText' | 'markAsReadAndTyping' | 'downloadMedia'>;
  accounts: Pick<WhatsAppAccountResolver, 'forMerchant'>;
  transcriber: Transcriber;
  imageReader: ImageReader;
  agent: Pick<AgentService, 'reply'>;
  queue: KeyedQueue;
  logger: Logger;
  now?: () => Date;
}

/**
 * Traitement d'un message WhatsApp entrant, de bout en bout : identification du
 * commerçant et du client, transcription ou lecture du média, enregistrement, réponse
 * de l'agent.
 */
export class InboundMessageService {
  constructor(private readonly deps: InboundMessageServiceDeps) {}

  /** Met le message en file : ceux d'un même client sont traités un par un, dans l'ordre. */
  enqueue(event: InboundWhatsAppEvent): Promise<void> {
    const key = `whatsapp:${event.phoneNumberId}:${event.message.from}`;
    return this.deps.queue.run(key, () => this.handle(event));
  }

  private async handle(event: InboundWhatsAppEvent): Promise<void> {
    const { logger } = this.deps;
    const { message } = event;

    if (SILENT_TYPES.has(message.type)) return;

    const merchant = await this.deps.merchants.findByWhatsAppPhoneNumberId(event.phoneNumberId);
    if (!merchant) {
      logger.warn({ phoneNumberId: event.phoneNumberId }, 'WhatsApp : numéro rattaché à aucun commerçant');
      return;
    }

    // Meta rejoue ses webhooks : on s'arrête avant toute transcription payante.
    if (await this.deps.messages.existsByExternalId(merchant.id, message.id)) {
      logger.debug({ messageId: message.id }, 'WhatsApp : message déjà traité');
      return;
    }

    const account = await this.deps.accounts.forMerchant(merchant);
    const customer = await this.deps.customers.upsertFromChannel({
      merchantId: merchant.id,
      channel: 'whatsapp',
      channelUserId: message.from,
      displayName: event.contactName,
      phone: normalizePhone(message.from),
    });
    const conversation = await this.deps.conversations.getOrCreate({
      merchantId: merchant.id,
      customerId: customer.id,
      channel: 'whatsapp',
    });

    const aiActive =
      !merchant.ai_paused &&
      !conversation.ai_paused &&
      conversation.status !== 'human_handoff' &&
      merchant.subscription_status !== 'canceled';

    if (aiActive) {
      // Sans attendre : l'accusé de lecture ne doit pas retarder la réponse.
      void this.deps.whatsapp.markAsReadAndTyping(account, message.id);
    }

    const normalized = await this.normalize(message, merchant, account);
    const inserted = await this.deps.messages.insert({
      conversationId: conversation.id,
      merchantId: merchant.id,
      role: 'customer',
      contentType: normalized.contentType,
      content: normalized.content,
      mediaId: normalized.mediaId,
      mediaMimeType: normalized.mediaMimeType,
      externalMessageId: message.id,
    });
    if (!inserted) return; // doublon reçu en parallèle

    const nowIso = (this.deps.now?.() ?? new Date()).toISOString();
    if (conversation.status === 'closed') conversation.status = 'active';
    await this.deps.conversations.update(conversation.id, {
      status: conversation.status,
      last_inbound_at: nowIso,
      last_message_at: nowIso,
    });

    if (!aiActive) {
      logger.info(
        { conversationId: conversation.id },
        'WhatsApp : message enregistré, IA en pause sur ce fil',
      );
      return;
    }

    let reply: string | null = null;
    try {
      reply = await this.deps.agent.reply({ merchant, customer, conversation });
    } catch (error) {
      logger.error({ err: error, conversationId: conversation.id }, "Échec de l'agent IA");
    }

    if (reply === null) {
      reply = FALLBACK_REPLY;
      // L'excuse est enregistrée : au message suivant, l'agent saura qu'il n'a pas répondu.
      await this.deps.messages.insert({
        conversationId: conversation.id,
        merchantId: merchant.id,
        role: 'assistant',
        content: reply,
      });
    }

    await this.deps.whatsapp.sendText(account, message.from, reply);
    await this.deps.conversations.update(conversation.id, {
      last_message_at: (this.deps.now?.() ?? new Date()).toISOString(),
    });
  }

  /** Ramène tout type de message à un texte que l'agent peut lire. */
  private async normalize(
    message: WhatsAppInboundMessage,
    merchant: MerchantRow,
    account: WhatsAppAccount,
  ): Promise<NormalizedContent> {
    const { logger } = this.deps;

    switch (message.type) {
      case 'text':
        return { contentType: 'text', content: message.text?.body ?? '' };

      case 'audio': {
        const media = message.audio;
        if (!media) break;
        let content = "[Note vocale] (transcription impossible — demande au client d'écrire son message)";
        try {
          const audio = await this.deps.whatsapp.downloadMedia(account, media.id);
          const transcript = await this.deps.transcriber.transcribe(
            { data: audio.data, mimeType: media.mime_type ?? audio.mimeType },
            merchant.locale.slice(0, 2),
          );
          content = transcript
            ? `[Note vocale] ${transcript}`
            : '[Note vocale] (inaudible — demande au client de répéter ou d’écrire)';
        } catch (error) {
          logger.error({ err: error, mediaId: media.id }, 'Transcription de la note vocale impossible');
        }
        return {
          contentType: 'audio',
          content,
          mediaId: media.id,
          mediaMimeType: media.mime_type,
        };
      }

      case 'image': {
        const media = message.image;
        if (!media) break;
        const caption = media.caption?.trim() || null;
        const base = { contentType: 'image' as const, mediaId: media.id, mediaMimeType: media.mime_type };

        // La lecture de photos fait partie des offres Pro et Multi-boutiques.
        if (merchant.plan === 'starter') {
          return {
            ...base,
            content: `[Photo] (photo non lue — demande au client d'écrire ou de dicter sa commande)${
              caption ? ` Légende : ${caption}` : ''
            }`,
          };
        }
        let description = "(photo illisible — demande au client d'écrire sa commande)";
        try {
          const image = await this.deps.whatsapp.downloadMedia(account, media.id);
          description = await this.deps.imageReader.describe(
            { data: image.data, mimeType: media.mime_type ?? image.mimeType },
            caption,
          );
        } catch (error) {
          logger.error({ err: error, mediaId: media.id }, 'Lecture de la photo impossible');
        }
        return {
          ...base,
          content: `[Photo] ${description}${caption ? `\nLégende du client : ${caption}` : ''}`,
        };
      }

      case 'location': {
        const location = message.location;
        if (!location) break;
        const label = [location.name, location.address].filter(Boolean).join(', ');
        return {
          contentType: 'text',
          content: `[Position partagée] ${label || 'sans adresse'} (${location.latitude}, ${location.longitude})`,
        };
      }

      case 'interactive': {
        const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
        if (!reply) break;
        return { contentType: 'interactive', content: reply.title };
      }

      case 'button':
        if (!message.button) break;
        return { contentType: 'interactive', content: message.button.text };
    }

    return {
      contentType: 'text',
      content: `[Message de type « ${message.type} » non pris en charge — demande au client d'écrire ou de dicter sa demande]`,
    };
  }
}
