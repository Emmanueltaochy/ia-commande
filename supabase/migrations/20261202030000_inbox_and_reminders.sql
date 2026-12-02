-- =============================================================================
-- Boîte de réception du dashboard et relance des paniers abandonnés.
-- =============================================================================

-- La boîte de réception affiche les messages en direct.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.messages;
  end if;
end;
$$;

-- Une seule relance par commande impayée.
alter table public.orders add column payment_reminder_sent_at timestamptz;

create index orders_payment_reminder_idx
  on public.orders (created_at)
  where status = 'awaiting_payment' and payment_reminder_sent_at is null;

-- -----------------------------------------------------------------------------
-- Réserve les commandes à relancer et les marque comme relancées, en une seule
-- opération : deux exécutions simultanées ne relancent jamais le même client.
--
-- Une commande est relancée si :
--   * son lien de paiement a été envoyé il y a plus de `p_older_than` et reste valable ;
--   * la boutique est sur une offre qui inclut la relance (Pro, Multi-boutiques),
--     abonnement non résilié, IA active ;
--   * le client a écrit il y a moins de 23 h (au-delà, WhatsApp et Instagram
--     n'autorisent plus de message libre).
-- Réservée au backend (service_role).
-- -----------------------------------------------------------------------------
create or replace function public.claim_payment_reminders(
  p_older_than interval default interval '15 minutes',
  p_limit      integer default 50
)
returns setof uuid
language sql
set search_path = ''
as $$
  update public.orders o
     set payment_reminder_sent_at = now()
   where o.id in (
     select o2.id
       from public.orders o2
       join public.merchants m on m.id = o2.merchant_id
       join public.conversations c on c.id = o2.conversation_id
      where o2.status = 'awaiting_payment'
        and o2.payment_reminder_sent_at is null
        and o2.checkout_url is not null
        and o2.created_at < now() - p_older_than
        and (o2.checkout_expires_at is null or o2.checkout_expires_at > now() + interval '2 minutes')
        and m.plan in ('pro', 'multi')
        and m.subscription_status <> 'canceled'
        and not m.ai_paused
        and not c.ai_paused
        and c.status = 'awaiting_payment'
        and c.last_inbound_at > now() - interval '23 hours'
      order by o2.created_at
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
      for update of o2 skip locked
   )
  returning o.id;
$$;

revoke execute on function public.claim_payment_reminders(interval, integer) from public, anon, authenticated;
grant execute on function public.claim_payment_reminders(interval, integer) to service_role;
