import { randomBytes } from 'node:crypto';
import type { Logger } from '../../config/logger.js';
import type { SecretBox } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { normalizePhone } from '../../lib/format.js';
import type { MerchantIntegrationsRepository } from '../../repositories/merchantIntegrations.repository.js';
import type { MerchantsRepository } from '../../repositories/merchants.repository.js';
import type { ProductsRepository } from '../../repositories/products.repository.js';
import type { Currency, MerchantRow } from '../../types/database.js';
import type { InstagramClient } from '../messaging/instagramClient.js';
import type { WhatsAppClient } from '../messaging/whatsappClient.js';
import type { UberTokenProvider } from '../uber/uberTokenProvider.js';

export class SetupError extends AppError {}

const COUNTRY_DEFAULTS: Record<MerchantRow['country'], { currency: Currency; timezone: string }> = {
  FR: { currency: 'EUR', timezone: 'Europe/Paris' },
  BE: { currency: 'EUR', timezone: 'Europe/Brussels' },
  CH: { currency: 'CHF', timezone: 'Europe/Zurich' },
};

export interface NewShop {
  name: string;
  vertical: string;
  country: MerchantRow['country'];
  pickupAddress: string;
  pickupPhone: string;
}

export interface SetupStatus {
  shop: boolean;
  catalog: boolean;
  whatsapp: boolean;
  delivery: boolean;
  payments: boolean;
}

export interface IntegrationsSummary {
  whatsapp: { connected: boolean; displayNumber: string | null; phoneNumberId: string | null };
  instagram: { connected: boolean; accountId: string | null };
  uber: { connected: boolean; customerId: string | null; usesPlatformAccount: boolean };
  /** Adresses à déclarer chez Meta et Uber pour recevoir les messages et les statuts. */
  webhooks: { whatsapp: string; instagram: string; uber: string };
}

export function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'boutique'}-${randomBytes(3).toString('hex')}`;
}

export interface MerchantSetupDeps {
  merchants: Pick<
    MerchantsRepository,
    'findByOwnerUserId' | 'create' | 'setWhatsAppNumber' | 'setInstagramAccount'
  >;
  integrations: Pick<MerchantIntegrationsRepository, 'findByMerchantId' | 'upsert'>;
  products: Pick<ProductsRepository, 'count'>;
  whatsapp: Pick<WhatsAppClient, 'getPhoneNumber'>;
  instagram: Pick<InstagramClient, 'getAccount'>;
  uberTokens: Pick<UberTokenProvider, 'getAccessToken' | 'invalidate'>;
  secretBox: SecretBox;
  apiBaseUrl: string;
  /** Vrai si un compte Uber Direct de la plateforme sert de repli (démo, sandbox). */
  hasPlatformUberAccount: boolean;
  logger: Logger;
}

/** Mise en service d'une boutique par le commerçant lui-même : création, canaux, livraison. */
export class MerchantSetupService {
  constructor(private readonly deps: MerchantSetupDeps) {}

  async createShop(user: { id: string; email: string | null }, shop: NewShop): Promise<MerchantRow> {
    if (await this.deps.merchants.findByOwnerUserId(user.id)) {
      throw new SetupError('Une boutique est déjà rattachée à ce compte.', 409, 'shop_exists');
    }
    const phone = normalizePhone(shop.pickupPhone);
    if (!phone) {
      throw new SetupError(
        'Numéro de téléphone invalide. Utilisez le format international, par exemple +41 22 123 45 67.',
        400,
        'invalid_phone',
      );
    }
    const defaults = COUNTRY_DEFAULTS[shop.country];
    const merchant = await this.deps.merchants.create({
      owner_user_id: user.id,
      name: shop.name,
      slug: slugify(shop.name),
      vertical: shop.vertical,
      contact_email: user.email,
      country: shop.country,
      currency: defaults.currency,
      timezone: defaults.timezone,
      pickup_address: shop.pickupAddress,
      pickup_phone: phone,
    });
    this.deps.logger.info({ merchantId: merchant.id, country: shop.country }, 'Boutique créée');
    return merchant;
  }

  /**
   * Enregistre le numéro WhatsApp du commerçant. Le couple numéro / jeton est d'abord
   * vérifié auprès de Meta : on ne stocke jamais des identifiants qui ne marchent pas.
   */
  async connectWhatsApp(
    merchant: MerchantRow,
    input: { phoneNumberId: string; accessToken: string },
  ): Promise<{ displayNumber: string | null }> {
    let displayNumber: string | null;
    try {
      const info = await this.deps.whatsapp.getPhoneNumber(input);
      displayNumber = info.displayPhoneNumber;
    } catch (error) {
      this.deps.logger.warn({ err: error, merchantId: merchant.id }, 'Identifiants WhatsApp refusés');
      throw new SetupError(
        'Meta a refusé ces identifiants. Vérifiez l’identifiant du numéro et le jeton d’accès.',
        422,
        'whatsapp_rejected',
      );
    }
    const saved = await this.deps.merchants.setWhatsAppNumber(merchant.id, {
      phoneNumberId: input.phoneNumberId,
      displayNumber,
    });
    if (saved === 'already_used') {
      throw new SetupError('Ce numéro WhatsApp est déjà relié à une autre boutique.', 409, 'whatsapp_already_used');
    }
    await this.deps.integrations.upsert(merchant.id, {
      whatsapp_access_token_enc: this.deps.secretBox.encrypt(input.accessToken),
    });
    this.deps.logger.info({ merchantId: merchant.id }, 'WhatsApp connecté');
    return { displayNumber };
  }

  /** Enregistre le compte Instagram professionnel du commerçant, après vérification du jeton. */
  async connectInstagram(
    merchant: MerchantRow,
    input: { accessToken: string },
  ): Promise<{ username: string | null }> {
    let account: { accountId: string; username: string | null };
    try {
      account = await this.deps.instagram.getAccount(input.accessToken);
    } catch (error) {
      this.deps.logger.warn({ err: error, merchantId: merchant.id }, 'Jeton Instagram refusé');
      throw new SetupError('Instagram a refusé ce jeton d’accès. Générez-en un nouveau et réessayez.', 422, 'instagram_rejected');
    }
    const saved = await this.deps.merchants.setInstagramAccount(merchant.id, account.accountId);
    if (saved === 'already_used') {
      throw new SetupError('Ce compte Instagram est déjà relié à une autre boutique.', 409, 'instagram_already_used');
    }
    await this.deps.integrations.upsert(merchant.id, {
      instagram_access_token_enc: this.deps.secretBox.encrypt(input.accessToken),
    });
    this.deps.logger.info({ merchantId: merchant.id }, 'Instagram connecté');
    return { username: account.username };
  }

  /** Enregistre le compte Uber Direct du commerçant après avoir obtenu un jeton avec. */
  async connectUber(
    merchant: MerchantRow,
    input: { customerId: string; clientId: string; clientSecret: string; webhookSigningKey?: string | null },
  ): Promise<void> {
    try {
      this.deps.uberTokens.invalidate(input.clientId);
      await this.deps.uberTokens.getAccessToken(input);
    } catch (error) {
      this.deps.logger.warn({ err: error, merchantId: merchant.id }, 'Identifiants Uber Direct refusés');
      throw new SetupError(
        'Uber a refusé ces identifiants. Vérifiez le Client ID et le Client Secret de votre compte Uber Direct.',
        422,
        'uber_rejected',
      );
    }
    await this.deps.integrations.upsert(merchant.id, {
      uber_customer_id: input.customerId,
      uber_client_id: input.clientId,
      uber_client_secret_enc: this.deps.secretBox.encrypt(input.clientSecret),
      ...(input.webhookSigningKey && {
        uber_webhook_signing_key_enc: this.deps.secretBox.encrypt(input.webhookSigningKey),
      }),
    });
    this.deps.logger.info({ merchantId: merchant.id }, 'Uber Direct connecté');
  }

  /** État des connexions, sans jamais renvoyer un secret. */
  async integrations(merchant: MerchantRow): Promise<IntegrationsSummary> {
    const row = await this.deps.integrations.findByMerchantId(merchant.id);
    const base = this.deps.apiBaseUrl.replace(/\/$/, '');
    const ownUber = Boolean(row?.uber_customer_id && row.uber_client_id && row.uber_client_secret_enc);
    return {
      whatsapp: {
        connected: Boolean(merchant.whatsapp_phone_number_id && row?.whatsapp_access_token_enc),
        displayNumber: merchant.whatsapp_display_number,
        phoneNumberId: merchant.whatsapp_phone_number_id,
      },
      instagram: {
        connected: Boolean(merchant.instagram_account_id && row?.instagram_access_token_enc),
        accountId: merchant.instagram_account_id,
      },
      uber: {
        connected: ownUber || this.deps.hasPlatformUberAccount,
        customerId: row?.uber_customer_id ?? null,
        usesPlatformAccount: !ownUber && this.deps.hasPlatformUberAccount,
      },
      webhooks: {
        whatsapp: `${base}/webhooks/whatsapp`,
        instagram: `${base}/webhooks/instagram`,
        uber: `${base}/webhooks/uber`,
      },
    };
  }

  /** Ce qu'il reste à faire avant de pouvoir prendre une première commande. */
  async status(merchant: MerchantRow): Promise<SetupStatus> {
    const [summary, productCount] = await Promise.all([
      this.integrations(merchant),
      this.deps.products.count(merchant.id),
    ]);
    return {
      shop: Boolean(merchant.pickup_address && merchant.pickup_phone),
      catalog: productCount > 0,
      // Un seul canal suffit pour recevoir des commandes.
      whatsapp: summary.whatsapp.connected || summary.instagram.connected,
      delivery: summary.uber.connected,
      payments: merchant.stripe_charges_enabled,
    };
  }
}
