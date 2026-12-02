import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { MerchantRow } from '../types/database.js';

export class MerchantsRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string): Promise<MerchantRow | null> {
    const { data, error } = await this.db.from('merchants').select('*').eq('id', id).maybeSingle();
    if (error) throw new DatabaseError('merchants.findById', error);
    return data as MerchantRow | null;
  }

  async findByWhatsAppPhoneNumberId(phoneNumberId: string): Promise<MerchantRow | null> {
    const { data, error } = await this.db
      .from('merchants')
      .select('*')
      .eq('whatsapp_phone_number_id', phoneNumberId)
      .maybeSingle();
    if (error) throw new DatabaseError('merchants.findByWhatsAppPhoneNumberId', error);
    return data as MerchantRow | null;
  }

  async findByOwnerUserId(userId: string): Promise<MerchantRow | null> {
    const { data, error } = await this.db
      .from('merchants')
      .select('*')
      .eq('owner_user_id', userId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new DatabaseError('merchants.findByOwnerUserId', error);
    return data as MerchantRow | null;
  }

  async setStripeAccount(id: string, stripeAccountId: string): Promise<void> {
    const { error } = await this.db
      .from('merchants')
      .update({ stripe_account_id: stripeAccountId })
      .eq('id', id);
    if (error) throw new DatabaseError('merchants.setStripeAccount', error);
  }

  /** Répercute l'état du compte connecté (webhook `account.updated`). */
  async updateStripeStatus(
    stripeAccountId: string,
    status: { chargesEnabled: boolean; payoutsEnabled: boolean },
  ): Promise<void> {
    const { error } = await this.db
      .from('merchants')
      .update({
        stripe_charges_enabled: status.chargesEnabled,
        stripe_payouts_enabled: status.payoutsEnabled,
      })
      .eq('stripe_account_id', stripeAccountId);
    if (error) throw new DatabaseError('merchants.updateStripeStatus', error);
  }
}
