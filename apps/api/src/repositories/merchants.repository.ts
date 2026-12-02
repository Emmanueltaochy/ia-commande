import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { MerchantRow } from '../types/database.js';

export type NewMerchant = Pick<
  MerchantRow,
  | 'name'
  | 'slug'
  | 'vertical'
  | 'contact_email'
  | 'country'
  | 'currency'
  | 'timezone'
  | 'pickup_address'
  | 'pickup_phone'
> & { owner_user_id: string };

export type MerchantBilling = Pick<
  MerchantRow,
  | 'plan'
  | 'subscription_status'
  | 'stripe_customer_id'
  | 'stripe_subscription_id'
  | 'included_orders'
  | 'overage_fee_cents'
  | 'transaction_fee_bps'
> & { subscribed_at: string; canceled_at: string | null };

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

  async create(merchant: NewMerchant): Promise<MerchantRow> {
    const { data, error } = await this.db.from('merchants').insert(merchant).select('*').single();
    if (error) throw new DatabaseError('merchants.create', error);
    return data as MerchantRow;
  }

  async setWhatsAppNumber(
    id: string,
    whatsapp: { phoneNumberId: string; displayNumber: string | null },
  ): Promise<'ok' | 'already_used'> {
    const { error } = await this.db
      .from('merchants')
      .update({
        whatsapp_phone_number_id: whatsapp.phoneNumberId,
        whatsapp_display_number: whatsapp.displayNumber,
      })
      .eq('id', id);
    // Contrainte d'unicité : ce numéro est déjà rattaché à une autre boutique.
    if (error?.code === '23505') return 'already_used';
    if (error) throw new DatabaseError('merchants.setWhatsAppNumber', error);
    return 'ok';
  }

  async setInstagramAccount(id: string, instagramAccountId: string): Promise<'ok' | 'already_used'> {
    const { error } = await this.db
      .from('merchants')
      .update({ instagram_account_id: instagramAccountId })
      .eq('id', id);
    if (error?.code === '23505') return 'already_used';
    if (error) throw new DatabaseError('merchants.setInstagramAccount', error);
    return 'ok';
  }

  async findByInstagramAccountId(accountId: string): Promise<MerchantRow | null> {
    const { data, error } = await this.db
      .from('merchants')
      .select('*')
      .eq('instagram_account_id', accountId)
      .maybeSingle();
    if (error) throw new DatabaseError('merchants.findByInstagramAccountId', error);
    return data as MerchantRow | null;
  }

  async findByStripeCustomerId(customerId: string): Promise<MerchantRow | null> {
    const { data, error } = await this.db
      .from('merchants')
      .select('*')
      .eq('stripe_customer_id', customerId)
      .maybeSingle();
    if (error) throw new DatabaseError('merchants.findByStripeCustomerId', error);
    return data as MerchantRow | null;
  }

  /** Abonnement SaaS : champs pilotés par les webhooks de facturation Stripe. */
  async updateBilling(id: string, billing: Partial<MerchantBilling>): Promise<void> {
    const { error } = await this.db.from('merchants').update(billing).eq('id', id);
    if (error) throw new DatabaseError('merchants.updateBilling', error);
  }
}
