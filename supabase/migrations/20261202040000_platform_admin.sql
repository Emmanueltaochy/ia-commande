-- =============================================================================
-- Espace admin de la plateforme : qui y a accès, historique des indicateurs, et
-- fonctions d'agrégation. Tout est réservé au backend (service_role) : aucune de
-- ces données n'est lisible depuis le dashboard d'un commerçant.
-- =============================================================================

-- Dates d'abonnement : nécessaires pour mesurer l'attrition (churn).
alter table public.merchants
  add column subscribed_at timestamptz,
  add column canceled_at   timestamptz;

-- Administrateurs de la plateforme. Ajout manuel, par exemple :
--   insert into public.platform_admins (user_id)
--   select id from auth.users where email = 'vous@exemple.com';
create table public.platform_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Photographie quotidienne des indicateurs : donne l'historique (MRR, boutiques,
-- volume) qu'on ne peut pas reconstituer après coup.
create table public.platform_daily_snapshots (
  day        date primary key,
  payload    jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.platform_admins          enable row level security;
alter table public.platform_daily_snapshots enable row level security;
revoke all on table public.platform_admins, public.platform_daily_snapshots from anon, authenticated;

-- -----------------------------------------------------------------------------
-- Vue d'ensemble de la plateforme. Les montants restent par devise (EUR, CHF) :
-- aucune conversion n'est faite ici.
-- « Commande payée » = paid_at renseigné (les remboursements sont comptés à part).
-- -----------------------------------------------------------------------------
create or replace function public.admin_overview()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with
  paid as (
    select o.*, (o.paid_at >= now() - interval '30 days') as in_30d,
           (o.paid_at >= now() - interval '60 days' and o.paid_at < now() - interval '30 days') as in_prev_30d
      from public.orders o
     where o.paid_at is not null
  ),
  merchant_stats as (
    select
      count(*)                                                        as total,
      count(*) filter (where subscription_status = 'trialing')        as trialing,
      count(*) filter (where subscription_status = 'active')          as active,
      count(*) filter (where subscription_status = 'past_due')        as past_due,
      count(*) filter (where subscription_status = 'canceled')        as canceled,
      count(*) filter (where created_at >= now() - interval '30 days') as new_30d,
      count(*) filter (where canceled_at >= now() - interval '30 days') as churned_30d,
      count(*) filter (where subscribed_at < now() - interval '30 days'
                         and (canceled_at is null or canceled_at >= now() - interval '30 days')) as subscribers_30d_ago,
      count(*) filter (where whatsapp_phone_number_id is not null)    as with_whatsapp,
      count(*) filter (where instagram_account_id is not null)        as with_instagram,
      count(*) filter (where stripe_charges_enabled)                  as with_payments,
      count(*) filter (where ai_paused)                               as ai_paused
    from public.merchants
  ),
  currency_stats as (
    select
      p.currency,
      coalesce(sum(p.total_cents) filter (where p.in_30d), 0)            as gmv_30d,
      coalesce(sum(p.total_cents) filter (where p.in_prev_30d), 0)       as gmv_prev_30d,
      coalesce(sum(p.total_cents), 0)                                    as gmv_total,
      coalesce(sum(p.application_fee_cents) filter (where p.in_30d), 0)  as fees_30d,
      coalesce(sum(p.application_fee_cents), 0)                          as fees_total,
      coalesce(sum(p.delivery_fee_cents) filter (where p.in_30d), 0)     as delivery_fees_30d,
      count(*) filter (where p.in_30d)                                   as orders_30d,
      count(*) filter (where p.in_prev_30d)                              as orders_prev_30d,
      count(*)                                                           as orders_total,
      coalesce(sum(p.total_cents) filter (where p.status = 'refunded'), 0) as refunded_total
    from paid p
    group by p.currency
  ),
  overage as (
    -- Commandes au-delà du forfait, mois civil en cours, boutiques abonnées.
    select m.currency,
           sum(greatest(coalesce(c.orders, 0) - m.included_orders, 0) * m.overage_fee_cents) as overage_cents
      from public.merchants m
      left join (
        select merchant_id, count(*) as orders
          from public.orders
         where paid_at >= date_trunc('month', now())
         group by merchant_id
      ) c on c.merchant_id = m.id
     where m.subscription_status in ('active', 'past_due')
     group by m.currency
  ),
  subscribers as (
    select plan, currency, count(*) as merchants
      from public.merchants
     where subscription_status in ('active', 'past_due')
     group by plan, currency
  ),
  funnel as (
    select
      count(*)                                                       as checkouts,
      count(*) filter (where paid_at is not null)                    as paid,
      count(*) filter (where status = 'delivered')                   as delivered,
      count(*) filter (where status = 'delivery_failed')             as delivery_failed,
      count(*) filter (where status = 'refunded')                    as refunded,
      count(*) filter (where status = 'canceled')                    as canceled,
      count(*) filter (where channel = 'whatsapp' and paid_at is not null)  as paid_whatsapp,
      count(*) filter (where channel = 'instagram' and paid_at is not null) as paid_instagram,
      round(avg(extract(epoch from (delivered_at - paid_at)) / 60)
            filter (where delivered_at is not null and paid_at is not null))::integer as avg_delivery_minutes
    from public.orders
    where created_at >= now() - interval '30 days'
  ),
  daily as (
    select d.day::date as day, c.currency,
           count(p.id) as orders,
           coalesce(sum(p.total_cents), 0) as gmv,
           coalesce(sum(p.application_fee_cents), 0) as fees
      from generate_series(current_date - 89, current_date, interval '1 day') as d(day)
      cross join (values ('EUR'), ('CHF')) as c(currency)
      left join paid p on p.paid_at::date = d.day::date and p.currency = c.currency
     group by 1, 2
  ),
  monthly as (
    select to_char(m.month, 'YYYY-MM') as month,
           (select count(*) from public.merchants x where date_trunc('month', x.created_at) = m.month)    as new_merchants,
           (select count(*) from public.merchants x where date_trunc('month', x.subscribed_at) = m.month) as new_subscribers,
           (select count(*) from public.merchants x where date_trunc('month', x.canceled_at) = m.month)   as churned
      from generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') as m(month)
  )
  select jsonb_build_object(
    'generated_at', now(),
    'merchants', (
      select to_jsonb(s) || jsonb_build_object(
        'activated', (select count(distinct merchant_id) from paid),
        'active_30d', (select count(distinct merchant_id) from paid where in_30d),
        'with_delivery', (select count(*) from public.merchant_integrations where uber_client_secret_enc is not null),
        'with_catalog', (select count(distinct merchant_id) from public.products),
        'by_plan', (select coalesce(jsonb_object_agg(plan, n), '{}') from (select plan::text, count(*) n from public.merchants group by 1) t),
        'by_country', (select coalesce(jsonb_object_agg(country, n), '{}') from (select country::text, count(*) n from public.merchants group by 1) t),
        'by_vertical', (select coalesce(jsonb_object_agg(vertical, n), '{}') from (select vertical::text, count(*) n from public.merchants group by 1) t)
      ) from merchant_stats s
    ),
    'subscribers', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from subscribers s),
    'by_currency', (
      select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object(
        'overage_month', coalesce((select overage_cents from overage o where o.currency = c.currency), 0)
      ) order by c.currency), '[]')
      from currency_stats c
    ),
    'funnel_30d', (
      select to_jsonb(f) || jsonb_build_object(
        'conversations', (select count(*) from public.conversations where last_inbound_at >= now() - interval '30 days'),
        'customer_messages', (select count(*) from public.messages where role = 'customer' and created_at >= now() - interval '30 days')
      ) from funnel f
    ),
    'customers', jsonb_build_object(
      'total', (select count(*) from public.customers),
      'buyers', (select count(*) from public.customers where orders_count >= 1),
      'repeat_buyers', (select count(*) from public.customers where orders_count >= 2)
    ),
    'catalog_products', (select count(*) from public.products),
    'operations', jsonb_build_object(
      'webhooks_failed_7d', (select count(*) from public.webhook_events where processed_at is null and error is not null and received_at >= now() - interval '7 days'),
      'orders_awaiting_courier', (select count(*) from public.orders where status = 'delivery_failed'),
      'subscriptions_past_due', (select past_due from merchant_stats)
    ),
    'daily', (select jsonb_agg(to_jsonb(d) order by d.day, d.currency) from daily d),
    'monthly', (select jsonb_agg(to_jsonb(m) order by m.month) from monthly m)
  );
$$;

-- -----------------------------------------------------------------------------
-- Une ligne par boutique, avec son activité et l'état de sa configuration.
-- -----------------------------------------------------------------------------
create or replace function public.admin_merchants()
returns table (
  id uuid, name text, vertical text, country text, currency text,
  contact_email text, plan text, subscription_status text,
  created_at timestamptz, subscribed_at timestamptz, canceled_at timestamptz,
  ai_paused boolean, has_whatsapp boolean, has_instagram boolean, has_delivery boolean,
  has_payments boolean, products bigint, customers bigint,
  orders_total bigint, orders_30d bigint, gmv_total bigint, gmv_30d bigint,
  fees_total bigint, fees_30d bigint, last_order_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select
    m.id, m.name, m.vertical::text, m.country::text, m.currency::text,
    m.contact_email, m.plan::text, m.subscription_status::text,
    m.created_at, m.subscribed_at, m.canceled_at,
    m.ai_paused,
    m.whatsapp_phone_number_id is not null,
    m.instagram_account_id is not null,
    coalesce(i.uber_client_secret_enc is not null, false),
    m.stripe_charges_enabled,
    (select count(*) from public.products p where p.merchant_id = m.id),
    (select count(*) from public.customers c where c.merchant_id = m.id),
    coalesce(o.orders_total, 0), coalesce(o.orders_30d, 0),
    coalesce(o.gmv_total, 0), coalesce(o.gmv_30d, 0),
    coalesce(o.fees_total, 0), coalesce(o.fees_30d, 0),
    o.last_order_at
  from public.merchants m
  left join public.merchant_integrations i on i.merchant_id = m.id
  left join (
    select merchant_id,
           count(*) as orders_total,
           count(*) filter (where paid_at >= now() - interval '30 days') as orders_30d,
           sum(total_cents) as gmv_total,
           sum(total_cents) filter (where paid_at >= now() - interval '30 days') as gmv_30d,
           sum(application_fee_cents) as fees_total,
           sum(application_fee_cents) filter (where paid_at >= now() - interval '30 days') as fees_30d,
           max(paid_at) as last_order_at
      from public.orders
     where paid_at is not null
     group by merchant_id
  ) o on o.merchant_id = m.id
  order by coalesce(o.gmv_30d, 0) desc, m.created_at desc;
$$;

-- Enregistre (ou rafraîchit) la photographie du jour, sans les séries détaillées.
create or replace function public.admin_capture_snapshot()
returns void
language sql
set search_path = ''
as $$
  insert into public.platform_daily_snapshots (day, payload)
  select current_date, public.admin_overview() - 'daily' - 'monthly'
  on conflict (day) do update set payload = excluded.payload, created_at = now();
$$;

revoke execute on function public.admin_overview(), public.admin_merchants(), public.admin_capture_snapshot()
  from public, anon, authenticated;
grant execute on function public.admin_overview(), public.admin_merchants(), public.admin_capture_snapshot()
  to service_role;
