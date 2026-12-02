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
}
