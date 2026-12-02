import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type {
  Channel,
  ConversationContext,
  ConversationRow,
  ConversationStatus,
} from '../types/database.js';

export class ConversationsRepository {
  constructor(private readonly db: Db) {}

  /** Un seul fil par client et par canal : on le crée au premier message. */
  async getOrCreate(input: {
    merchantId: string;
    customerId: string;
    channel: Channel;
  }): Promise<ConversationRow> {
    const { data, error } = await this.db
      .from('conversations')
      .upsert(
        { merchant_id: input.merchantId, customer_id: input.customerId, channel: input.channel },
        { onConflict: 'merchant_id,customer_id,channel' },
      )
      .select('*')
      .single();
    if (error) throw new DatabaseError('conversations.getOrCreate', error);
    return data as ConversationRow;
  }

  async findById(id: string): Promise<ConversationRow | null> {
    const { data, error } = await this.db
      .from('conversations')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new DatabaseError('conversations.findById', error);
    return data as ConversationRow | null;
  }

  async update(
    id: string,
    changes: Partial<{
      status: ConversationStatus;
      ai_paused: boolean;
      context: ConversationContext;
      last_inbound_at: string;
      last_message_at: string;
    }>,
  ): Promise<void> {
    const { error } = await this.db.from('conversations').update(changes).eq('id', id);
    if (error) throw new DatabaseError('conversations.update', error);
  }
}
