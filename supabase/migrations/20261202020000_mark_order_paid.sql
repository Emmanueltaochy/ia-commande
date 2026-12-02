-- =============================================================================
-- Passage d'une commande à « payée » (webhook Stripe checkout.session.completed).
--
-- Tout se fait dans une seule transaction :
--   * la commande passe de awaiting_payment à paid — une seule fois : si deux
--     webhooks arrivent en même temps, un seul obtient `true` ;
--   * le stock suivi des produits commandés est décrémenté (jamais sous zéro) ;
--   * les compteurs du client sont mis à jour ;
--   * le fil de discussion repasse en « actif ».
--
-- Renvoie true si la transition a eu lieu, false si la commande n'était plus en
-- attente de paiement. Réservée au backend (service_role).
-- =============================================================================
create or replace function public.mark_order_paid(
  p_order_id          uuid,
  p_payment_intent_id text default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  update public.orders
     set status = 'paid',
         paid_at = now(),
         stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id)
   where id = p_order_id
     and status = 'awaiting_payment'
  returning * into v_order;

  if not found then
    return false;
  end if;

  update public.products p
     set stock_quantity = greatest(p.stock_quantity - line.quantity, 0)
    from (
      select (item ->> 'product_id')::uuid as product_id,
             sum((item ->> 'quantity')::integer) as quantity
        from jsonb_array_elements(v_order.items) as item
       where item ->> 'product_id' is not null
       group by 1
    ) as line
   where p.id = line.product_id
     and p.merchant_id = v_order.merchant_id
     and p.stock_quantity is not null;

  update public.customers
     set orders_count = orders_count + 1,
         last_order_at = now()
   where id = v_order.customer_id;

  update public.conversations
     set status = 'active'
   where id = v_order.conversation_id
     and status = 'awaiting_payment';

  return true;
end;
$$;

revoke execute on function public.mark_order_paid(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_order_paid(uuid, text) to service_role;

-- Recherche d'un commerçant par compte Stripe connecté (webhook account.updated) :
-- la contrainte unique sur stripe_account_id fournit déjà l'index nécessaire.
