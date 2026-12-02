import type { SecretBox } from '../../lib/crypto.js';
import { ConfigurationError } from '../../lib/errors.js';
import type { MerchantIntegrationsRepository } from '../../repositories/merchantIntegrations.repository.js';
import type { MerchantRow } from '../../types/database.js';
import type { WhatsAppAccount } from './whatsappClient.js';

/** Retrouve le numéro WhatsApp d'un commerçant et son jeton d'accès (déchiffré). */
export class WhatsAppAccountResolver {
  constructor(
    private readonly integrations: Pick<MerchantIntegrationsRepository, 'findByMerchantId'>,
    private readonly secretBox: SecretBox,
    /** Numéro de démonstration de la plateforme, dont le jeton vient de l'environnement. */
    private readonly demo?: WhatsAppAccount,
  ) {}

  async forMerchant(
    merchant: Pick<MerchantRow, 'id' | 'whatsapp_phone_number_id'>,
  ): Promise<WhatsAppAccount> {
    const phoneNumberId = merchant.whatsapp_phone_number_id;
    if (!phoneNumberId) {
      throw new ConfigurationError(`Aucun numéro WhatsApp pour le commerçant ${merchant.id}`);
    }
    const row = await this.integrations.findByMerchantId(merchant.id);
    if (row?.whatsapp_access_token_enc) {
      return { phoneNumberId, accessToken: this.secretBox.decrypt(row.whatsapp_access_token_enc) };
    }
    if (this.demo && this.demo.phoneNumberId === phoneNumberId) {
      return this.demo;
    }
    throw new ConfigurationError(`Aucun jeton WhatsApp pour le commerçant ${merchant.id}`);
  }
}
