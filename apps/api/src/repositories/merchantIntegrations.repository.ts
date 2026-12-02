import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { MerchantIntegrationRow } from '../types/database.js';

export class MerchantIntegrationsRepository {
  constructor(private readonly db: Db) {}

  async findByMerchantId(merchantId: string): Promise<MerchantIntegrationRow | null> {
    const { data, error } = await this.db
      .from('merchant_integrations')
      .select('*')
      .eq('merchant_id', merchantId)
      .maybeSingle();
    if (error) throw new DatabaseError('merchant_integrations.findByMerchantId', error);
    return data as MerchantIntegrationRow | null;
  }

  async findByUberCustomerId(customerId: string): Promise<MerchantIntegrationRow | null> {
    const { data, error } = await this.db
      .from('merchant_integrations')
      .select('*')
      .eq('uber_customer_id', customerId)
      .limit(1)
      .maybeSingle();
    if (error) throw new DatabaseError('merchant_integrations.findByUberCustomerId', error);
    return data as MerchantIntegrationRow | null;
  }

  /** Crée ou complète les identifiants d'un commerçant ; les champs absents sont conservés. */
  async upsert(
    merchantId: string,
    fields: Partial<Omit<MerchantIntegrationRow, 'merchant_id'>>,
  ): Promise<void> {
    const { error } = await this.db
      .from('merchant_integrations')
      .upsert({ merchant_id: merchantId, ...fields }, { onConflict: 'merchant_id' });
    if (error) throw new DatabaseError('merchant_integrations.upsert', error);
  }
}
