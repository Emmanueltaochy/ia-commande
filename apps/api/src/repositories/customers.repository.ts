import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { Channel, CustomerRow } from '../types/database.js';

export class CustomersRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string): Promise<CustomerRow | null> {
    const { data, error } = await this.db.from('customers').select('*').eq('id', id).maybeSingle();
    if (error) throw new DatabaseError('customers.findById', error);
    return data as CustomerRow | null;
  }

  /** Crée le client à son premier message, sinon rafraîchit son nom et son numéro. */
  async upsertFromChannel(input: {
    merchantId: string;
    channel: Channel;
    channelUserId: string;
    displayName?: string | null;
    phone?: string | null;
  }): Promise<CustomerRow> {
    const { data, error } = await this.db
      .from('customers')
      .upsert(
        {
          merchant_id: input.merchantId,
          channel: input.channel,
          channel_user_id: input.channelUserId,
          ...(input.displayName && { display_name: input.displayName }),
          ...(input.phone && { phone: input.phone }),
        },
        { onConflict: 'merchant_id,channel,channel_user_id' },
      )
      .select('*')
      .single();
    if (error) throw new DatabaseError('customers.upsertFromChannel', error);
    return data as CustomerRow;
  }

  async saveDeliveryDetails(
    id: string,
    details: { address: string; notes: string | null; phone?: string | null },
  ): Promise<void> {
    const { error } = await this.db
      .from('customers')
      .update({
        default_address: details.address,
        default_dropoff_notes: details.notes,
        ...(details.phone && { phone: details.phone }),
      })
      .eq('id', id);
    if (error) throw new DatabaseError('customers.saveDeliveryDetails', error);
  }
}
