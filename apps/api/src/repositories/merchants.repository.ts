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
}
