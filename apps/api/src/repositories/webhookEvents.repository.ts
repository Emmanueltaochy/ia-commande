import { DatabaseError } from '../lib/errors.js';
import type { Db } from '../lib/supabase.js';
import type { WebhookProvider } from '../types/database.js';

export type WebhookClaim =
  /** Jamais vu, ou vu mais dont le traitement avait échoué : à traiter. */
  | { outcome: 'process'; id: string }
  /** Déjà traité avec succès : à ignorer. */
  | { outcome: 'duplicate' };

export interface IncomingWebhookEvent {
  provider: WebhookProvider;
  eventId: string;
  eventType: string | null;
  merchantId?: string | null;
  payload: unknown;
}

/** Idempotence des webhooks : chaque événement n'est traité qu'une fois avec succès. */
export class WebhookEventsRepository {
  constructor(private readonly db: Db) {}

  async claim(event: IncomingWebhookEvent): Promise<WebhookClaim> {
    const { data: inserted, error: insertError } = await this.db
      .from('webhook_events')
      .upsert(
        {
          provider: event.provider,
          event_id: event.eventId,
          event_type: event.eventType,
          merchant_id: event.merchantId ?? null,
          payload: event.payload,
        },
        { onConflict: 'provider,event_id', ignoreDuplicates: true },
      )
      .select('id');
    if (insertError) throw new DatabaseError('webhook_events.claim', insertError);

    const created = inserted?.[0] as { id: string } | undefined;
    if (created) return { outcome: 'process', id: created.id };

    const { data: existing, error: selectError } = await this.db
      .from('webhook_events')
      .select('id, processed_at')
      .eq('provider', event.provider)
      .eq('event_id', event.eventId)
      .single();
    if (selectError) throw new DatabaseError('webhook_events.claim', selectError);

    const row = existing as { id: string; processed_at: string | null };
    return row.processed_at ? { outcome: 'duplicate' } : { outcome: 'process', id: row.id };
  }

  async markProcessed(id: string): Promise<void> {
    const { error } = await this.db
      .from('webhook_events')
      .update({ processed_at: new Date().toISOString(), error: null })
      .eq('id', id);
    if (error) throw new DatabaseError('webhook_events.markProcessed', error);
  }

  async markFailed(id: string, reason: string): Promise<void> {
    const { error } = await this.db
      .from('webhook_events')
      .update({ error: reason.slice(0, 2000) })
      .eq('id', id);
    if (error) throw new DatabaseError('webhook_events.markFailed', error);
  }
}
