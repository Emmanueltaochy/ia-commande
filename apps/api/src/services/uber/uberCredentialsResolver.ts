import type { SecretBox } from '../../lib/crypto.js';
import { ConfigurationError } from '../../lib/errors.js';
import type { MerchantIntegrationsRepository } from '../../repositories/merchantIntegrations.repository.js';
import type { UberCredentials } from '../../types/uber.js';

export interface UberFallbackConfig {
  credentials?: UberCredentials;
  webhookSigningKey?: string;
}

/**
 * Retrouve les identifiants Uber Direct d'un commerçant (déchiffrés depuis
 * `merchant_integrations`), avec repli sur ceux de l'environnement (sandbox / démo).
 */
export class UberCredentialsResolver {
  constructor(
    private readonly integrations: MerchantIntegrationsRepository,
    private readonly secretBox: SecretBox,
    private readonly fallback: UberFallbackConfig,
  ) {}

  async forMerchant(merchantId: string): Promise<UberCredentials> {
    const row = await this.integrations.findByMerchantId(merchantId);
    if (row?.uber_customer_id && row.uber_client_id && row.uber_client_secret_enc) {
      return {
        customerId: row.uber_customer_id,
        clientId: row.uber_client_id,
        clientSecret: this.secretBox.decrypt(row.uber_client_secret_enc),
      };
    }
    if (this.fallback.credentials) {
      return this.fallback.credentials;
    }
    throw new ConfigurationError(
      `Aucun identifiant Uber Direct configuré pour le commerçant ${merchantId}`,
    );
  }

  /** Clé de signature des webhooks pour un `customer_id` Uber donné. */
  async webhookSigningKey(customerId: string | undefined): Promise<string | null> {
    if (customerId) {
      const row = await this.integrations.findByUberCustomerId(customerId);
      if (row?.uber_webhook_signing_key_enc) {
        return this.secretBox.decrypt(row.uber_webhook_signing_key_enc);
      }
    }
    return this.fallback.webhookSigningKey ?? null;
  }
}
