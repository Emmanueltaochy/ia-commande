import type { Logger } from '../../config/logger.js';
import { normalizePhone } from '../../lib/format.js';
import type { KeyedQueue } from '../../lib/keyedQueue.js';
import type { ConversationsRepository } from '../../repositories/conversations.repository.js';
import type { CustomersRepository } from '../../repositories/customers.repository.js';
import type { MessagesRepository } from '../../repositories/messages.repository.js';
import type { MerchantRow, MessageContentType } from '../../types/database.js';
import type { AgentService } from '../ai/agent.service.js';
import type { ImageReader, Transcriber } from '../ai/ports.js';
import type { ChannelGateway, ChannelGateways } from './channelGateway.js';
import type { InboundContent, InboundEvent } from './inboundEvent.js';

export const FALLBACK_REPLY =
  "Désolé, j'ai un petit souci technique. Pouvez-vous renvoyer votre message dans un instant ?";

interface NormalizedContent {
  contentType: MessageContentType;
  content: string;
  mediaId?: string;
  mediaMimeType?: string;
}

export interface InboundMessageServiceDeps {
  gateways: ChannelGateways;
  customers: Pick<CustomersRepository, 'upsertFromChannel'>;
  conversations: Pick<ConversationsRepository, 'getOrCreate' | 'update'>;
  messages: Pick<MessagesRepository, 'existsByExternalId' | 'insert'>;
  transcriber: Transcriber;
  imageReader: ImageReader;
  agent: Pick<AgentService, 'reply'>;
  queue: KeyedQueue;
  logger: Logger;
  now?: () => Date;
}

/**
 * Traitement d'un message entrant, de bout en bout et quel que soit le canal :
 * identification du commerçant et du client, transcription ou lecture du média,
 * enregistrement, réponse de l'agent.
 */
export class InboundMessageService {
  constructor(private readonly deps: InboundMessageServiceDeps) {}

  /** Met le message en file : ceux d'un même client sont traités un par un, dans l'ordre. */
  enqueue(event: InboundEvent): Promise<void> {
    const key = `${event.channel}:${event.accountId}:${event.from}`;
    return this.deps.queue.run(key, () => this.handle(event));
  }

  private async handle(event: InboundEvent): Promise<void> {
    const { logger } = this.deps;
    if (event.content.type === 'silent') return;

    const gateway = this.deps.gateways[event.channel];
    if (!gateway) {
      logger.warn({ channel: event.channel }, 'Message reçu sur un canal non configuré');
      return;
    }
    const merchant = await gateway.findMerchant(event.accountId);
    if (!merchant) {
      logger.warn(
        { channel: event.channel, accountId: event.accountId },
        'Message reçu sur un compte rattaché à aucun commerçant',
      );
      return;
    }

    // Meta rejoue ses webhooks : on s'arrête avant toute transcription payante.
    if (await this.deps.messages.existsByExternalId(merchant.id, event.messageId)) {
      logger.debug({ messageId: event.messageId }, 'Message déjà traité');
      return;
    }

    const customer = await this.deps.customers.upsertFromChannel({
      merchantId: merchant.id,
      channel: event.channel,
      channelUserId: event.from,
      displayName: event.contactName,
      // Sur WhatsApp l'identifiant du client est son numéro ; sur Instagram, l'agent le demandera.
      phone: event.channel === 'whatsapp' ? normalizePhone(event.from) : null,
    });
    const conversation = await this.deps.conversations.getOrCreate({
      merchantId: merchant.id,
      customerId: customer.id,
      channel: event.channel,
    });

    const aiActive =
      !merchant.ai_paused &&
      !conversation.ai_paused &&
      conversation.status !== 'human_handoff' &&
      merchant.subscription_status !== 'canceled';

    if (aiActive) {
      // Sans attendre : l'accusé de lecture ne doit pas retarder la réponse.
      void gateway.acknowledge(merchant, event.from, event.messageId);
    }

    const normalized = await this.normalize(event.content, merchant, gateway);
    const inserted = await this.deps.messages.insert({
      conversationId: conversation.id,
      merchantId: merchant.id,
      role: 'customer',
      contentType: normalized.contentType,
      content: normalized.content,
      mediaId: normalized.mediaId,
      mediaMimeType: normalized.mediaMimeType,
      externalMessageId: event.messageId,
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
      logger.info({ conversationId: conversation.id }, 'Message enregistré, IA en pause sur ce fil');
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

    await gateway.sendText(merchant, event.from, reply);
    await this.deps.conversations.update(conversation.id, {
      last_message_at: (this.deps.now?.() ?? new Date()).toISOString(),
    });
  }

  /** Ramène tout type de message à un texte que l'agent peut lire. */
  private async normalize(
    content: InboundContent,
    merchant: MerchantRow,
    gateway: ChannelGateway,
  ): Promise<NormalizedContent> {
    const { logger } = this.deps;

    switch (content.type) {
      case 'text':
        return { contentType: 'text', content: content.text };

      case 'choice':
        return { contentType: 'interactive', content: content.text };

      case 'location':
        return {
          contentType: 'text',
          content: `[Position partagée] ${content.label ?? 'sans adresse'} (${content.latitude}, ${content.longitude})`,
        };

      case 'audio': {
        let text = "[Note vocale] (transcription impossible — demande au client d'écrire son message)";
        try {
          const audio = await gateway.downloadMedia(merchant, content.media);
          const transcript = await this.deps.transcriber.transcribe(
            { data: audio.data, mimeType: content.media.mimeType ?? audio.mimeType },
            merchant.locale.slice(0, 2),
          );
          text = transcript
            ? `[Note vocale] ${transcript}`
            : '[Note vocale] (inaudible — demande au client de répéter ou d’écrire)';
        } catch (error) {
          logger.error({ err: error }, 'Transcription de la note vocale impossible');
        }
        return {
          contentType: 'audio',
          content: text,
          mediaId: content.media.id,
          mediaMimeType: content.media.mimeType,
        };
      }

      case 'image': {
        const base = {
          contentType: 'image' as const,
          mediaId: content.media.id,
          mediaMimeType: content.media.mimeType,
        };
        // La lecture de photos fait partie des offres Pro et Multi-boutiques.
        if (merchant.plan === 'starter') {
          return {
            ...base,
            content: `[Photo] (photo non lue — demande au client d'écrire ou de dicter sa commande)${
              content.caption ? ` Légende : ${content.caption}` : ''
            }`,
          };
        }
        let description = "(photo illisible — demande au client d'écrire sa commande)";
        try {
          const image = await gateway.downloadMedia(merchant, content.media);
          description = await this.deps.imageReader.describe(
            { data: image.data, mimeType: content.media.mimeType ?? image.mimeType },
            content.caption,
          );
        } catch (error) {
          logger.error({ err: error }, 'Lecture de la photo impossible');
        }
        return {
          ...base,
          content: `[Photo] ${description}${content.caption ? `\nLégende du client : ${content.caption}` : ''}`,
        };
      }

      default:
        return {
          contentType: 'text',
          content: `[Message de type « ${content.type === 'unsupported' ? content.kind : content.type} » non pris en charge — demande au client d'écrire ou de dicter sa demande]`,
        };
    }
  }
}
