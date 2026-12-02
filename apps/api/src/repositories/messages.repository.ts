import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type {
  MessageContentType,
  MessageRole,
  MessageRow,
  StoredToolCall,
} from '../types/database.js';

export interface NewMessage {
  conversationId: string;
  merchantId: string;
  role: MessageRole;
  contentType?: MessageContentType;
  content?: string | null;
  mediaId?: string | null;
  mediaMimeType?: string | null;
  toolCalls?: StoredToolCall[] | null;
  toolCallId?: string | null;
  externalMessageId?: string | null;
}

const UNIQUE_VIOLATION = '23505';

export class MessagesRepository {
  constructor(private readonly db: Db) {}

  async existsByExternalId(merchantId: string, externalMessageId: string): Promise<boolean> {
    const { count, error } = await this.db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('merchant_id', merchantId)
      .eq('external_message_id', externalMessageId);
    if (error) throw new DatabaseError('messages.existsByExternalId', error);
    return (count ?? 0) > 0;
  }

  /**
   * Insère un message. Renvoie `false` si un message portant le même identifiant
   * externe existe déjà (webhook Meta rejoué) : l'appelant doit alors s'arrêter.
   */
  async insert(message: NewMessage): Promise<boolean> {
    const { error } = await this.db.from('messages').insert({
      conversation_id: message.conversationId,
      merchant_id: message.merchantId,
      role: message.role,
      content_type: message.contentType ?? 'text',
      content: message.content ?? null,
      media_id: message.mediaId ?? null,
      media_mime_type: message.mediaMimeType ?? null,
      tool_calls: message.toolCalls ?? null,
      tool_call_id: message.toolCallId ?? null,
      external_message_id: message.externalMessageId ?? null,
    });
    if (error?.code === UNIQUE_VIOLATION) return false;
    if (error) throw new DatabaseError('messages.insert', error);
    return true;
  }

  /** Les `limit` derniers messages du fil, du plus ancien au plus récent. */
  async listRecent(conversationId: string, limit: number): Promise<MessageRow[]> {
    const { data, error } = await this.db
      .from('messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new DatabaseError('messages.listRecent', error);
    return (data as MessageRow[]).reverse();
  }
}
