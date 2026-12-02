import type { SecretBox } from '../../lib/crypto.js';
import { ConfigurationError } from '../../lib/errors.js';
import type { MerchantIntegrationsRepository } from '../../repositories/merchantIntegrations.repository.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { MerchantRow } from '../../types/database.js';
import type { ChannelGateway, DownloadedMedia, MediaRef } from './channelGateway.js';
import type { InstagramAccount, InstagramClient } from './instagramClient.js';
import type { WhatsAppAccountResolver } from './whatsappAccountResolver.js';
import type { WhatsAppClient } from './whatsappClient.js';

export class WhatsAppGateway implements ChannelGateway {
  constructor(
    private readonly merchants: Pick<MerchantsRepository, 'findByWhatsAppPhoneNumberId'>,
    private readonly accounts: Pick<WhatsAppAccountResolver, 'forMerchant'>,
    private readonly client: Pick<WhatsAppClient, 'sendText' | 'markAsReadAndTyping' | 'downloadMedia'>,
  ) {}

  findMerchant(accountId: string): Promise<MerchantRow | null> {
    return this.merchants.findByWhatsAppPhoneNumberId(accountId);
  }

  async sendText(merchant: MerchantRow, recipientId: string, text: string): Promise<void> {
    await this.client.sendText(await this.accounts.forMerchant(merchant), recipientId, text);
  }

  async acknowledge(merchant: MerchantRow, _recipientId: string, messageId: string): Promise<void> {
    try {
      await this.client.markAsReadAndTyping(await this.accounts.forMerchant(merchant), messageId);
    } catch {
      // Cosmétique : un jeton manquant sera signalé à l'envoi de la réponse.
    }
  }

  async downloadMedia(merchant: MerchantRow, media: MediaRef): Promise<DownloadedMedia> {
    if (!media.id) throw new ConfigurationError('Média WhatsApp sans identifiant');
    return this.client.downloadMedia(await this.accounts.forMerchant(merchant), media.id);
  }
}

export class InstagramGateway implements ChannelGateway {
  constructor(
    private readonly merchants: Pick<MerchantsRepository, 'findByInstagramAccountId'>,
    private readonly integrations: Pick<MerchantIntegrationsRepository, 'findByMerchantId'>,
    private readonly secretBox: SecretBox,
    private readonly client: Pick<InstagramClient, 'sendText' | 'markSeenAndTyping' | 'downloadAttachment'>,
  ) {}

  findMerchant(accountId: string): Promise<MerchantRow | null> {
    return this.merchants.findByInstagramAccountId(accountId);
  }

  private async account(merchant: MerchantRow): Promise<InstagramAccount> {
    const row = await this.integrations.findByMerchantId(merchant.id);
    if (!merchant.instagram_account_id || !row?.instagram_access_token_enc) {
      throw new ConfigurationError(`Instagram non connecté pour le commerçant ${merchant.id}`);
    }
    return {
      accountId: merchant.instagram_account_id,
      accessToken: this.secretBox.decrypt(row.instagram_access_token_enc),
    };
  }

  async sendText(merchant: MerchantRow, recipientId: string, text: string): Promise<void> {
    await this.client.sendText(await this.account(merchant), recipientId, text);
  }

  async acknowledge(merchant: MerchantRow, recipientId: string): Promise<void> {
    try {
      await this.client.markSeenAndTyping(await this.account(merchant), recipientId);
    } catch {
      // Cosmétique.
    }
  }

  async downloadMedia(_merchant: MerchantRow, media: MediaRef): Promise<DownloadedMedia> {
    if (!media.url) throw new ConfigurationError('Pièce jointe Instagram sans URL');
    return this.client.downloadAttachment(media.url);
  }
}
